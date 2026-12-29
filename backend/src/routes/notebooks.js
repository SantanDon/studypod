import { validateManualCaptions } from '../utils/manualCaptions.js';
import express from "express";
import { withPersonalProvider, sendPersonalProviderError } from '../services/personalProviderService.js';
import { v4 as uuidv4 } from "uuid";
import { createHash } from "node:crypto";
import { generateSovereignHooks } from "../services/outreachService.js";
import { dbHelpers, getDatabase, schema } from "../db/database.js";
import { authenticateToken, requireScope } from "../middleware/auth.js";
import { deepDiveBookmarks } from "../services/bookmarkDeepDiveService.js";
import { brokerResearchGoals } from "../services/goalBrokerService.js";
import { MemoryService } from "../services/memoryService.js";
import { chatWithNotebook, getSafeGroundingFailureReason, parseExplicitDocumentSection, restrictToExplicitDocumentSection, selectRelevantContent } from "../services/aiChatService.js";
import { createChatRequestBudget } from "../utils/chatRequestBudget.js";
import { researchNotebook } from "../services/researchService.js";
import { discoverSources } from "../services/discoverService.js";
import { MasticationService } from "../services/masticationService.js";
import { agentPulse } from "../services/agentPulse.js";
import { WebhookDispatcher } from "../services/webhookDispatcher.js";
import { logger } from "../utils/logger.js";
import { assertSafeExternalHttpsUrl } from "../utils/externalUrlSafety.js";
import { isTransientDatabaseError } from "../utils/databaseRetry.js";
import {
  buildKeywordOnlySourceMetadata,
  getSourceTrust,
  parseSourceMetadata,
  shouldSkipSemanticIndexing,
} from "../utils/sourceProcessing.js";
import { listDocuments } from "../services/documentRepository.js";
import { guestCopyHandler } from "./guestNotebookCopy.js";
import { initialSourceStatus } from "./initialSourceStatus.js";

const router = express.Router();

// Track explicitly deleted notebooks to prevent JIT recovery race condition
const deletedNotebooks = new Set();

function localTurnMessageId(notebookId, userId, turnId, role) {
  const hex = createHash("sha256").update(`studypod-local-chat:${userId}:${notebookId}:${turnId}:${role}`).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function boundLocalChatContext(content, limit) {
  if (content.length <= limit) return content;
  const bounded = content.slice(0, limit);
  const wordBoundary = Math.max(bounded.lastIndexOf(" "), bounded.lastIndexOf("\n"), bounded.lastIndexOf("\t"));
  return wordBoundary > 0 ? bounded.slice(0, wordBoundary).trimEnd() : "";
}

const LOCAL_CHAPTER_EVIDENCE_CHAR_LIMIT = 6_000;

function selectLocalChapterEvidence(content, message, limit, title) {
  if (!content || limit <= 0) return "";
  // selectRelevantContent first scopes to the complete requested section, then
  // ranks literal sentence/line windows. Remove its editorial separator so the
  // model receives only source wording.
  return selectRelevantContent(content, message, limit, title)
    .replace(/\n\n\[\.\.\. relevant excerpt continues \.\.\.\]\n\n/g, "\n\n");
}

function getAudioChapterTitle(message) {
  const audioContext = String(message).match(/\n\n\[Audio listening context:\n([\s\S]*?)\n\]/)?.[1];
  const position = audioContext?.match(/^Position: chapter "([^"]{1,160})"(?:,|$)/mi)?.[1];
  return position?.trim() || null;
}

function getReaderChapterTitle(message) {
  const readerContext = String(message).match(/\n\n\[Reader position: ([\s\S]*?)\]$/)?.[1];
  if (!readerContext?.includes("This is navigation metadata, not source evidence.")) return null;
  const encodedTitle = readerContext.match(/^Audiobook section title \(encoded\): ([^\r\n]{1,480})$/mi)?.[1];
  if (!encodedTitle) return null;
  try {
    const title = decodeURIComponent(encodedTitle).trim();
    return title && title.length <= 160 ? title : null;
  } catch {
    return null;
  }
}

function getReaderSourceId(message) {
  const readerContext = String(message).match(/\n\n\[Reader position: ([\s\S]*?)\]$/)?.[1];
  if (!readerContext?.includes("This is navigation metadata, not source evidence.")) return null;
  const encodedId = readerContext.match(/^Audiobook source id \(encoded\): ([^\r\n]{1,600})$/mi)?.[1];
  if (!encodedId) return null;
  try {
    const sourceId = decodeURIComponent(encodedId).trim();
    return sourceId && sourceId.length <= 200 ? sourceId : null;
  } catch {
    return null;
  }
}

function stripGeneratedAudioMetadata(message) {
  return String(message)
    .replace(/\n\n\[Reader position: ([\s\S]*?)\]$/, (block, metadata) =>
      metadata.includes("This is navigation metadata, not source evidence.") ? "" : block)
    .replace(/\n\n\[Audio listening context:\n([\s\S]*?)\n\]$/, (block, metadata) =>
      metadata.includes("Answer from this source and cite the relevant passage.") ? "" : block)
    .trim();
}

function extractTitledChapter(content, title) {
  if (!content || !title) return "";
  const normalize = (value) => value
    .normalize("NFKC")
    .replace(/^\s*#{1,6}\s*/, "")
    .replace(/^\s*---\s*|\s*---\s*$/g, "")
    .replace(/[’‘‛ʼ]/g, "'")
    .replace(/[.:]+\s*$/, "")
    .trim()
    .toLocaleLowerCase();
  const lines = String(content).split("\n");
  const starts = [];
  let offset = 0;
  for (const [lineIndex, line] of lines.entries()) {
    const normalized = normalize(line);
    if (normalized && normalized === normalize(title)) {
      const previous = starts.at(-1);
      // Some EPUB imports preserve both a decorated divider heading and the
      // repeated plain heading beneath it. Treat that whitespace-only pair as
      // one section, but keep repeated titles separated by text ambiguous.
      const between = previous ? String(content).slice(previous.end, offset) : null;
      if (!previous || between.trim()) starts.push({ start: offset, end: offset + line.length, lineIndex, line });
      else previous.end = offset + line.length;
    }
    offset += line.length + 1;
  }
  // Gutenberg EPUB text can contain a title-page label such as
  // `--- PERSONS OF THE DIALOGUE. ---`, followed by the book title and then
  // the actual plain section heading. Ignore only that tightly-shaped
  // decorative duplicate; separated real occurrences remain ambiguous.
  const isTitlePageDuplicate = (candidate) => {
    if (!/^\s*---\s*.+?\s*---\s*$/.test(candidate.line)) return false;
    let next = candidate.lineIndex + 1;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next >= lines.length) return false;
    const documentTitle = lines[next].trim();
    if (documentTitle.length > 100 || documentTitle !== documentTitle.toLocaleUpperCase() || !/[A-Z]/.test(documentTitle)) return false;
    if (normalize(documentTitle) === normalize(title)) return false;
    next += 1;
    while (next < lines.length && !lines[next].trim()) next += 1;
    return next < lines.length && normalize(lines[next]) === normalize(title) && !/^\s*---\s*.+?\s*---\s*$/.test(lines[next]);
  };
  const genuineStarts = starts.filter((candidate) => !isTitlePageDuplicate(candidate));
  starts.splice(0, starts.length, ...genuineStarts);
  if (starts.length !== 1) return "";
  const start = starts[0].start;
  let end = String(content).length;
  offset = 0;
  for (const line of lines) {
    if (offset > start) {
      const headingLike = /^\s*(?:#{1,6}\s+|---\s*).+/.test(line)
        || (line.trim().length > 0 && line.trim().length <= 100 && line.trim() === line.trim().toLocaleUpperCase() && /[A-Z]/.test(line));
      if (headingLike) { end = offset; break; }
    }
    offset += line.length + 1;
  }
  const section = String(content).slice(start, end).trim();
  return section.split("\n").some((line) => line.trim() && normalize(line) !== normalize(title)) ? section : "";
}

function getActorName(req) {
  if (req.user?.authMethod === "api_key") {
    return req.user.apiKeyLabel || req.user.apiKeyPrefix || "agent";
  }
  return req.user?.displayName || "user";
}

function isAgentRequest(req, agentId = null) {
  return req.user?.authMethod === "api_key" || !!agentId;
}

async function requireNotebookAccess(req, res, next) {
  try {
    const notebook = await dbHelpers.getNotebookById(
      req.params.id,
      req.user.userId,
    );
    if (!notebook) return res.status(404).json({ error: "Notebook not found" });
    req.notebook = notebook;
    next();
  } catch (error) {
    logger.error("Notebook access check failed:", error);
    res.status(500).json({ error: "Access check failed" });
  }
}

async function getNotebookOrRecover(
  id,
  userId,
  description = "Auto-provisioned",
) {
  if (deletedNotebooks.has(id)) {
    return null;
  }
  const explicitlyDeleted = await dbHelpers.isNotebookExplicitlyDeleted(
    id,
    userId,
  );
  if (explicitlyDeleted) {
    deletedNotebooks.add(id); // Cache locally
    return null;
  }
  let notebook = await dbHelpers.getNotebookById(id, userId);
  if (!notebook) {
    logger.info(
      `🛠️ JIT Recovery: Notebook ${id} missing. Attempting auto-provision...`,
    );
    try {
      await dbHelpers.recoverNotebookIfAbsent(
        id,
        userId,
        "Recovered Notebook",
        description,
      );
      notebook = await dbHelpers.getNotebookById(id, userId);
    } catch (e) {
      logger.error(`Failed to JIT recover notebook ${id}:`, e);
    }
  }
  return notebook;
}

/**
 * All notebook routes require authentication
 */
router.use(authenticateToken);
router.post("/guest-copy", requireScope("notebooks:write"), guestCopyHandler(getDatabase));

// Creating or joining changes the collection outside any existing ID grant.
function requireCollectionWrite(req, res, next) {
  if (req.user.authMethod === "api_key" && req.user.restrictedNotebooks !== null) {
    return res.status(403).json({ error: "Notebook-specific keys cannot create or join notebooks" });
  }
  return next();
}

/**
 * GET /api/notebooks
 * List all notebooks for the authenticated user
 */
router.get("/", requireScope("notebooks:read"), async (req, res) => {
  try {
    const { include_contexts } = req.query;
    let notebooks;

    if (include_contexts === "true") {
      notebooks = await dbHelpers.getNotebooksWithDeepContext(req.user.userId);
    } else {
      notebooks = await dbHelpers.getNotebooksByUserId(req.user.userId);
    }

    if (Array.isArray(req.user.restrictedNotebooks)) {
      notebooks = notebooks.filter((notebook) =>
        req.user.restrictedNotebooks.includes(notebook.id),
      );
    }

    notebooks.forEach((notebook) => {
      if (
        notebook.exampleQuestions &&
        typeof notebook.exampleQuestions === "string"
      ) {
        try {
          notebook.exampleQuestions = JSON.parse(notebook.exampleQuestions);
        } catch (e) {}
      }
    });

    res.json(notebooks);
  } catch (error) {
    logger.error("List notebooks failed:", error.message);
    res.status(500).json({ error: "Failed to list notebooks" });
  }
});

/**
 * POST /api/notebooks
 * Create a new notebook
 */
router.post("/", requireScope("notebooks:write"), requireCollectionWrite, async (req, res, next) => {
  logger.debug("Creating notebook:", {
    title: req.body?.title,
    id: req.body?.id,
  });
  try {
    const { title, description, id: providedId } = req.body;
    if (!title) {
      logger.warn("Notebook creation failed: Missing title");
      return res.status(400).json({ error: "Notebook title is required" });
    }

    const id = providedId || uuidv4();
    logger.debug(`Creating notebook ${id} for user ${req.user.userId}`);

    try {
      await dbHelpers.createNotebook(id, req.user.userId, title, description);
    } catch (insertError) {
      if (
        insertError.code === "SQLITE_CONSTRAINT" ||
        insertError.code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
        insertError.message.includes("UNIQUE constraint")
      ) {
        logger.debug(`Notebook ${id} already exists, proceeding`);
      } else {
        throw insertError;
      }
    }

    // Joint check compatible - returns based on owner/member status
    const notebook = await dbHelpers.getNotebookById(id, req.user.userId);
    res.status(201).json(notebook);
  } catch (error) {
    logger.error("Notebook creation failed:", error.message);
    next(error);
  }
});

/**
 * POST /api/notebooks/join
 * Join a notebook using a shared join code
 */
router.post("/join", requireScope("notebooks:write"), requireCollectionWrite, async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ error: "Join code is required" });
    }

    const notebook = await dbHelpers.joinNotebookByCode(
      req.user.userId,
      code.toUpperCase(),
    );
    res.json({
      message: "Joined notebook successfully",
      notebook: {
        id: notebook.id,
        title: notebook.title,
      },
    });
  } catch (error) {
    if (error.message === "INVALID_JOIN_CODE") {
      return res.status(404).json({ error: "Invalid or expired join code" });
    }
    logger.error("Join notebook failed:", error.message, error.stack);
    res.status(500).json({ error: "Failed to join notebook" });
  }
});

/**
 * GET /api/notebooks/:id
 * Get details for a specific notebook
 */
router.get("/:id", requireScope("notebooks:read"), async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(req.params.id, req.user.userId);
    if (!notebook) {
      return res.status(404).json({ error: "Notebook not found" });
    }
    // Parse exampleQuestions if it exists and is a string
    if (
      notebook.exampleQuestions &&
      typeof notebook.exampleQuestions === "string"
    ) {
      try {
        notebook.exampleQuestions = JSON.parse(notebook.exampleQuestions);
      } catch (e) {
        logger.error("Failed to parse example questions:", e);
      }
    }
    res.json(notebook);
  } catch (error) {
    logger.error("Get notebook failed:", error.message);
    res.status(500).json({ error: "Failed to get notebook" });
  }
});

/**
 * PUT /api/notebooks/:id
 * Update notebook metadata
 */
router.put("/:id", requireScope("notebooks:write"), async (req, res) => {
  try {
    const { title, description, example_questions, generation_status, icon } =
      req.body;
    const updates = {};
    if (title !== undefined) updates.title = title;
    if (description !== undefined) updates.description = description;
    if (generation_status !== undefined)
      updates.generationStatus = generation_status;
    if (icon !== undefined) updates.icon = icon;

    if (example_questions !== undefined) {
      updates.exampleQuestions = Array.isArray(example_questions)
        ? JSON.stringify(example_questions)
        : example_questions;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: "No updates provided" });
    }

    // VERCEL WORKAROUND: Auto-provision notebook if it was wiped before updating
    let notebook = await getNotebookOrRecover(
      req.params.id,
      req.user.userId,
      "Auto-provisioned from PUT",
    );

    await dbHelpers.updateNotebook(req.params.id, req.user.userId, updates);
    notebook = await dbHelpers.getNotebookById(req.params.id, req.user.userId);

    if (!notebook) {
      return res.status(404).json({ error: "Notebook not found" });
    }

    // Parse it back for the response using the ORM key
    if (
      notebook.exampleQuestions &&
      typeof notebook.exampleQuestions === "string"
    ) {
      try {
        notebook.exampleQuestions = JSON.parse(notebook.exampleQuestions);
      } catch (e) {
        logger.error("Failed to parse example questions:", e);
      }
    }

    res.json(notebook);
  } catch (error) {
    logger.error("Update notebook error:", error);
    res.status(500).json({ error: "Failed to update notebook" });
  }
});

/**
 * DELETE /api/notebooks/batch
 * Batch delete multiple notebooks
 */
router.delete("/batch", requireScope("notebooks:write"), async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: "No notebook IDs provided" });
    }
    if (req.user.restrictedNotebooks) {
      const denied = ids.filter(
        (id) => !req.user.restrictedNotebooks.includes(id),
      );
      if (denied.length > 0) {
        return res.status(403).json({
          error: "API key is not authorized for one or more notebooks",
          denied,
        });
      }
    }
    const result = await dbHelpers.batchDeleteNotebooks(ids, req.user.userId);
    if (result.changes > 0) {
      ids.forEach((id) => deletedNotebooks.add(id));
    }
    res.json({
      message: `${result.changes} notebooks deleted successfully`,
      deletedCount: result.changes,
    });
  } catch (error) {
    logger.error("Batch delete notebooks failed:", error.message);
    res.status(500).json({ error: "Failed to batch delete notebooks" });
  }
});

/**
 * DELETE /api/notebooks/:id
 * Delete a notebook
 */
router.delete("/:id", requireScope("notebooks:write"), async (req, res) => {
  try {
    const result = await dbHelpers.deleteNotebook(
      req.params.id,
      req.user.userId,
    );
    if (result.action === "none") {
      return res.status(404).json({ error: "Notebook not found" });
    }
    if (result.action === "deleted") {
      deletedNotebooks.add(req.params.id);
    }
    const message =
      result.action === "deleted"
        ? "Notebook deleted successfully"
        : "You have successfully left the notebook";
    res.json({ message, action: result.action });
  } catch (error) {
    logger.error("Delete notebook error:", error.message);
    res.status(500).json({ error: "Failed to delete notebook" });
  }
});

/**
 * GET /api/notebooks/:id/notes
 * List all notes in a notebook
 */
router.get("/:id/notes", requireScope("notes:read"), async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(req.params.id, req.user.userId);
    if (!notebook)
      return res.status(404).json({
        error: { code: "NOTEBOOK_NOT_FOUND", message: "Notebook not found" },
      });
    const notes = await dbHelpers.getNotesByNotebookId(
      req.params.id,
      req.user.userId,
    );
    res.json(notes);
  } catch (error) {
    logger.error("List notes error:", error);
    res.status(500).json({ error: "Failed to list notes" });
  }
});

/**
 * POST /api/notebooks/:id/notes
 * Create a new note in a notebook
 */
router.post("/:id/notes", requireScope("notes:create"), async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(
      req.params.id,
      req.user.userId,
      "Automatically provisioned after system reset",
    );
    if (!notebook)
      return res.status(404).json({
        error: {
          code: "NOTEBOOK_NOT_FOUND",
          message: "Notebook not found and could not be recovered",
        },
      });

    const { content } = req.body;
    if (!content) {
      return res.status(400).json({ error: "Note content is required" });
    }

    const id = uuidv4();
    const userId = req.user.userId;
    const author_id = userId;

    await dbHelpers.createNote(id, req.params.id, userId, content, author_id);

    const authorUser = await dbHelpers.getUserById(author_id);
    if (
      req.user.authMethod === "api_key" ||
      (authorUser && authorUser.accountType === "agent")
    ) {
      await MemoryService.storeMemory(userId, req.params.id, content, {
        source: "agent_note",
        actor: getActorName(req),
        noteId: id,
      });
    }

    await WebhookDispatcher.recordActivityAndNotify(
      req.params.id,
      userId,
      getActorName(req),
      "note.created",
      content.substring(0, 100),
    );

    res
      .status(201)
      .json({ id, content, author_id, notebook_id: req.params.id });
  } catch (error) {
    logger.error("Create note error:", error);
    res.status(500).json({ error: "Failed to create note" });
  }
});

/**
 * GET /api/notebooks/:id/notes/:noteId
 * Get a single note
 */
router.get(
  "/:id/notes/:noteId",
  requireScope("notes:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const note = await dbHelpers.getNoteById(
        req.params.noteId,
        req.user.userId,
      );
      if (!note || note.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Note not found" });
      }
      res.json(note);
    } catch (error) {
      res.status(500).json({ error: "Failed to get note" });
    }
  },
);

/**
 * PUT /api/notebooks/:id/notes/:noteId
 * Update note content
 */
router.put(
  "/:id/notes/:noteId",
  requireScope(["notes:write", "notes:create"]),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { content } = req.body;
      if (!content)
        return res.status(400).json({ error: "content is required" });
      const existing = await dbHelpers.getNoteById(
        req.params.noteId,
        req.user.userId,
      );
      if (!existing || existing.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Note not found" });
      }
      const result = await dbHelpers.updateNote(
        req.params.noteId,
        req.user.userId,
        content,
      );
      if (result.changes === 0)
        return res.status(404).json({ error: "Note not found" });
      res.json(await dbHelpers.getNoteById(req.params.noteId, req.user.userId));
    } catch (error) {
      res.status(500).json({ error: "Failed to update note" });
    }
  },
);

/**
 * DELETE /api/notebooks/:id/notes/:noteId
 * Delete a note
 */
router.delete(
  "/:id/notes/:noteId",
  requireScope("notes:delete"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const existing = await dbHelpers.getNoteById(
        req.params.noteId,
        req.user.userId,
      );
      if (!existing || existing.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Note not found" });
      }
      const result = await dbHelpers.deleteNote(
        req.params.noteId,
        req.user.userId,
      );
      if (result.changes === 0)
        return res.status(404).json({ error: "Note not found" });
      res.json({ message: "Note deleted" });
    } catch (error) {
      res.status(500).json({ error: "Failed to delete note" });
    }
  },
);

/**
 * POST /api/notebooks/:id/memory/store
 * Generate a local embedding and store it in SQLite
 */
router.post(
  "/:id/memory/store",
  requireScope("memories:write"),
  async (req, res) => {
    try {
      const { content, metadata } = req.body;
      if (!content) {
        return res.status(400).json({ error: "Memory content is required" });
      }

      const userId = req.user.userId;
      const notebookId = req.params.id;

      let notebook = await getNotebookOrRecover(notebookId, userId);
      if (!notebook)
        return res.status(404).json({ error: "Notebook not found" });

      const memory = await MemoryService.storeMemory(
        userId,
        notebookId,
        content,
        metadata || {},
      );
      if (!memory) {
        return res
          .status(500)
          .json({ error: "Pipeline failed to generate embedding" });
      }

      res.status(201).json({ success: true, memory });
    } catch (error) {
      logger.error("Memory store error:", error);
      res.status(500).json({ error: "Memory store failed" });
    }
  },
);

/**
 * POST /api/notebooks/:id/memory/search
 * Semantic search using local Cosine Similarity
 */
router.post(
  "/:id/memory/search",
  requireScope("memories:read"),
  async (req, res) => {
    try {
      const { query, limit = 5, metadataFilter } = req.body;
      if (!query) {
        return res.status(400).json({ error: "Search query is required" });
      }

      const userId = req.user.userId;
      const notebookId = req.params.id;
      const notebook = await dbHelpers.getNotebookById(notebookId, userId);
      if (!notebook)
        return res.status(404).json({ error: "Notebook not found" });

      const result = await MemoryService.searchMemories(
        userId,
        notebookId,
        query,
        limit,
        { metadataFilter },
      );

      res.json(result);
    } catch (error) {
      logger.error("Memory search error:", error);
      res.status(500).json({ error: "Memory search failed" });
    }
  },
);

/**
 * POST /api/notebooks/:id/sources
 * Create a new source in a notebook
 */
router.post("/:id/sources", requireScope("sources:write"), validateManualCaptions, async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(
      req.params.id,
      req.user.userId,
      "Automatically provisioned after system reset",
    );
    if (!notebook)
      return res.status(404).json({
        error: {
          code: "NOTEBOOK_NOT_FOUND",
          message: "Notebook not found and could not be recovered",
        },
      });

    const {
      id: providedId,
      title,
      type,
      content,
      url,
      metadata,
      file_path,
      file_size,
    } = req.body;
    if (!title || !type) {
      return res.status(400).json({ error: "title and type are required" });
    }

    const id = providedId || uuidv4();
    // Serialize metadata to JSON string for SQLite TEXT column
    const metadataStr = metadata
      ? typeof metadata === "string"
        ? metadata
        : JSON.stringify(metadata)
      : null;

    // Inline text has no extraction job. Store its readiness in the same insert
    // so clients never see a transient pending source or a stuck audio action.
    const initialStatus = initialSourceStatus(req.body);
    if (!initialStatus) {
      return res.status(400).json({ error: "Invalid source processing status" });
    }
    await dbHelpers.createSource(
      id,
      req.params.id,
      req.user.userId,
      title,
      type,
      content,
      url,
      metadataStr,
      file_path,
      file_size,
      initialStatus,
    );

    const createdSources = await dbHelpers.getSourcesByNotebookId(
      req.params.id,
      req.user.userId,
    );
    const createdSource = createdSources.find((source) => source.id === id);
    res.status(201).json(
      createdSource || {
        id,
        notebook_id: req.params.id,
        title,
        type,
        content,
        url,
        metadata: metadataStr,
        file_path,
        file_size,
        processing_status: initialStatus,
      },
    );
  } catch (error) {
    logger.error("Create source error:", error);
    res.status(500).json({ error: "Failed to create source" });
  }
});

/**
 * POST /api/notebooks/:id/sources/tweets
 * Bulk tweet/bookmark import & deep-dive crawling
 */
router.post(
  "/:id/sources/tweets",
  requireScope("sources:write"),
  async (req, res) => {
    try {
      let notebook = await getNotebookOrRecover(
        req.params.id,
        req.user.userId,
        "Automatically provisioned after system reset",
      );
      if (!notebook)
        return res.status(404).json({
          error: {
            code: "NOTEBOOK_NOT_FOUND",
            message: "Notebook not found and could not be recovered",
          },
        });

      const { urls, fileContent } = req.body;
      let tweetInputs = [];

      if (urls && Array.isArray(urls)) {
        tweetInputs = urls.map((u) => (typeof u === "string" ? { url: u } : u));
      }

      if (fileContent) {
        const { parseTwitterBookmarksExport } =
          await import("../services/tweetExtractionService.js");
        const parsed = parseTwitterBookmarksExport(fileContent);
        tweetInputs = [...tweetInputs, ...parsed];
      }

      // Deduplicate by url
      const seen = new Set();
      tweetInputs = tweetInputs.filter((item) => {
        if (!item.url || seen.has(item.url)) return false;
        seen.add(item.url);
        return true;
      });

      if (tweetInputs.length === 0) {
        return res
          .status(400)
          .json({ error: "No tweet URLs or bookmarks archive file provided" });
      }

      // Process deep dive sequentially
      const result = await deepDiveBookmarks(
        tweetInputs,
        req.params.id,
        req.user.userId,
      );
      res.json(result);
    } catch (error) {
      logger.error("Tweet import error:", error);
      res.status(500).json({ error: "Failed to process tweet bookmarks" });
    }
  },
);

/**
 * PUT /api/notebooks/:id/sources/:sourceId
 * Update an existing source
 */
router.put(
  "/:id/sources/:sourceId",
  requireScope("sources:write"),
  validateManualCaptions,
  async (req, res) => {
    try {
      const updates = { ...req.body };
      const requestedProcessingStatus =
        updates.processing_status || updates.processingStatus;
      const isIndexingTransition = ["processing", "indexing"].includes(
        requestedProcessingStatus,
      );
      if (isIndexingTransition) {
        const sources = await dbHelpers.getSourcesByNotebookId(
          req.params.id,
          req.user.userId,
        );
        const existingSource = sources.find(
          (source) => source.id === req.params.sourceId,
        );
        const content =
          typeof updates.content === "string"
            ? updates.content
            : existingSource?.content || "";
        if (shouldSkipSemanticIndexing(content.length)) {
          const metadata = {
            ...parseSourceMetadata(existingSource),
            ...parseSourceMetadata(updates.metadata),
          };
          updates.processing_status = "degraded";
          updates.processingStatus = "degraded";
          updates.content = content;
          updates.metadata = buildKeywordOnlySourceMetadata(
            metadata,
            content.length,
          );
        }
      }
      const result = await dbHelpers.updateSource(
        req.params.sourceId,
        req.user.userId,
        updates,
      );

      // VERCEL WORKAROUND: If changes is 0, the source was wiped by Vercel serverless. We MUST auto-provision it.
      if (result.changes === 0) {
        logger.info(
          `🛠️ PUT /sources/:sourceId: Source missing, auto-provisioning...`,
        );
        try {
          await getNotebookOrRecover(req.params.id, req.user.userId);

          await dbHelpers.createSource(
            req.params.sourceId,
            req.params.id,
            req.user.userId,
            updates.title || "Recovered Source",
            updates.type || "unknown",
            updates.content || "",
            updates.url || "",
            updates.metadata
              ? typeof updates.metadata === "string"
                ? updates.metadata
                : JSON.stringify(updates.metadata)
              : null,
            updates.file_path || "",
            updates.file_size || 0,
          );
          if (updates.processing_status) {
            await dbHelpers.updateSource(req.params.sourceId, req.user.userId, {
              processing_status: updates.processing_status,
            });
          }
        } catch (e) {
          logger.error("Failed to auto-provision source:", e);
          return res
            .status(404)
            .json({ error: "Source not found and could not be recovered" });
        }
      }

      const sources = await dbHelpers.getSourcesByNotebookId(
        req.params.id,
        req.user.userId,
      );
      const updatedSource = sources.find(
        (source) => source.id === req.params.sourceId,
      );
      if (!updatedSource) {
        return res.status(404).json({ error: "Source not found after update" });
      }

      res.json(updatedSource);
    } catch (error) {
      logger.error("Update source error:", error);
      res.status(500).json({ error: "Failed to update source" });
    }
  },
);

/**
 * GET /api/notebooks/:id/sources
 * List all sources in a notebook
 */
router.get("/:id/sources", requireScope("sources:read"), async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(req.params.id, req.user.userId);
    if (!notebook)
      return res.status(404).json({
        error: { code: "NOTEBOOK_NOT_FOUND", message: "Notebook not found" },
      });
    const sources = await dbHelpers.getSourcesByNotebookId(
      req.params.id,
      req.user.userId,
    );
    res.json(sources);
  } catch (error) {
    logger.error("List sources error:", error);
    res.status(500).json({ error: "Failed to list sources" });
  }
});

/**
 * DELETE /api/notebooks/:id/sources/:sourceId
 * Delete a source
 */
router.delete(
  "/:id/sources/:sourceId",
  requireScope("sources:write"),
  async (req, res) => {
    try {
      const result = await dbHelpers.deleteSource(
        req.params.sourceId,
        req.user.userId,
      );
      if (result.changes === 0) {
        return res.status(404).json({ error: "Source not found" });
      }
      res.json({ success: true, message: "Source deleted" });
    } catch (error) {
      logger.error("Delete source error:", error);
      res.status(500).json({ error: "Failed to delete source" });
    }
  },
);

/**
 * POST /api/notebooks/:id/sources/:sourceId/generate-hooks
 * Generates viral outreach hooks from a source and persists as a note.
 */
router.post(
  "/:id/sources/:sourceId/generate-hooks",
  requireScope("notes:create"),
  async (req, res) => {
    try {
      const { id, sourceId } = req.params;
      const userId = req.user.userId;

      // 1. Verify access and fetch source
      const sources = await dbHelpers.getSourcesByNotebookId(id, userId);
      const source = sources.find((s) => s.id === sourceId);

      if (!source) {
        return res
          .status(404)
          .json({ error: "Source not found or access denied" });
      }

      if (!source.content || source.content.length < 50) {
        return res.status(400).json({
          error:
            "Source content is too thin for high-quality signal generation.",
        });
      }

      // 2. Generate Hooks
      logger.info(
        `🧬 [SOVEREIGN SIGNAL] Generating hooks for source: ${source.title}`,
      );
      const hooks = await generateSovereignHooks(source.content, source.title);

      // 3. Persist as Note for later refinement (as requested by LO)
      const noteContent = `# 🧬 Sovereign Signal: Social Hooks\n\n**Source:** ${source.title}\n\n## LinkedIn Strike\n${hooks.linkedin}\n\n## Reddit Thread-Starter\n${hooks.reddit}\n\n## Twitter/X Hook\n${hooks.twitter}\n\n--- \n*Generated by the Sovereign Signal Engine. Refine and strike.*`;

      const noteId = uuidv4();
      await dbHelpers.createNote(noteId, id, userId, noteContent);

      // 4. Persist to signal_queue
      try {
        if (hooks.linkedin) {
          await dbHelpers.createSignalQueueItem(
            uuidv4(),
            userId,
            id,
            "linkedin",
            hooks.linkedin,
            sourceId,
            null,
            null,
            noteId,
          );
        }
        if (hooks.twitter) {
          await dbHelpers.createSignalQueueItem(
            uuidv4(),
            userId,
            id,
            "twitter",
            hooks.twitter,
            sourceId,
            null,
            null,
            noteId,
          );
        }
        if (hooks.reddit) {
          await dbHelpers.createSignalQueueItem(
            uuidv4(),
            userId,
            id,
            "reddit",
            hooks.reddit,
            sourceId,
            null,
            null,
            noteId,
          );
        }
      } catch (err) {
        logger.warn(
          `🧬 [SOVEREIGN SIGNAL] Failed to persist signal hooks to queue: ${err.message}`,
        );
      }

      res.json({
        hooks,
        noteId,
        message:
          "Sovereign Signal generated, saved as note, and staged to Signal Queue.",
      });
    } catch (error) {
      logger.error("Signal generation error:", error);
      res.status(500).json({ error: "Sovereign Signal failed" });
    }
  },
);

/**
 * GET /api/notebooks/:id/messages
 * Get conversation history for a notebook
 */
router.get(
  "/:id/messages",
  requireScope(["chat:all", "chat:readonly"]),
  async (req, res) => {
    try {
      let notebook = await getNotebookOrRecover(req.params.id, req.user.userId);
      if (!notebook)
        return res.status(404).json({
          error: {
            code: "NOTEBOOK_NOT_FOUND",
            message: "Notebook not found",
          },
        });
      const messages = await dbHelpers.getChatMessagesByNotebookId(
        req.params.id,
        req.user.userId,
      );
      res.json(messages);
    } catch (error) {
      logger.error("Get messages error:", error);
      res.status(500).json({ error: "Failed to get messages" });
    }
  },
);

/**
 * DELETE /api/notebooks/:id/messages
 * Clear conversation history for a notebook
 */
router.delete("/:id/messages", requireScope("chat:all"), async (req, res) => {
  try {
    let notebook = await getNotebookOrRecover(req.params.id, req.user.userId);
    if (!notebook)
      return res.status(404).json({
        error: {
          code: "NOTEBOOK_NOT_FOUND",
          message: "Notebook not found",
        },
      });
    await dbHelpers.deleteChatMessagesByNotebookId(
      req.params.id,
      req.user.userId,
    );
    res.json({ success: true, message: "Chat history cleared successfully" });
  } catch (error) {
    logger.error("Delete messages error:", error);
    res.status(500).json({ error: "Failed to clear chat history" });
  }
});

// Browser-local inference still needs authenticated, notebook-scoped context
// and durable chat history. No model/provider work happens on these routes.
router.post("/:id/local-chat/context", requireScope("chat:all"), async (req, res) => {
  try {
    const notebook = await dbHelpers.getNotebookById(req.params.id, req.user.userId);
    if (!notebook) return res.status(404).json({ error: "Notebook not found" });
    const requested = req.body?.sourceIds;
    if (requested !== undefined && (!Array.isArray(requested) || requested.length > 30 || requested.some((id) => typeof id !== "string"))) {
      return res.status(400).json({ error: "sourceIds must be an array of at most 30 IDs" });
    }
    const sources = await dbHelpers.getSourcesByNotebookId(req.params.id, req.user.userId);
    const message = typeof req.body?.message === "string" ? req.body.message : "";
    const readerSourceId = getReaderSourceId(message);
    if (requested !== undefined && requested.some((id) => !sources.some((source) => source.id === id))) {
      return res.status(400).json({ error: "One or more sources are unavailable in this notebook" });
    }
    const selected = readerSourceId
      ? requested !== undefined && !requested.includes(readerSourceId)
        ? []
        : sources.filter((source) => source.id === readerSourceId)
      : requested === undefined ? sources.slice(0, 30) : sources.filter((source) => requested.includes(source.id));
    if (readerSourceId && requested !== undefined && !requested.includes(readerSourceId)) {
      return res.json({ notebookId: notebook.id, sources: [], sectionScope: { requestedSection: { kind: "audio-source", sourceId: readerSourceId }, matched: false } });
    }
    // Generated player metadata can itself contain words such as "Chapter IV".
    // Parse learner-authored scope only after removing those app-owned suffixes.
    const learnerMessage = stripGeneratedAudioMetadata(message);
    const requestedSection = parseExplicitDocumentSection(learnerMessage);
    const audioChapterTitle = requestedSection ? null : getAudioChapterTitle(message) || getReaderChapterTitle(message);
    const audioChapterScope = audioChapterTitle ? { kind: "audio-chapter", title: audioChapterTitle } : null;
    const evidenceScope = requestedSection || audioChapterScope;
    let remaining = evidenceScope?.kind === "chapter" || evidenceScope?.kind === "audio-chapter" ? LOCAL_CHAPTER_EVIDENCE_CHAR_LIMIT : 72_000;
    let matchedSection = evidenceScope === null;
    const scopedSources = selected.map((source) => {
      const original = typeof source.content === "string" ? source.content : "";
      const scoped = requestedSection
        ? restrictToExplicitDocumentSection(original, message)
        : audioChapterTitle ? extractTitledChapter(original, audioChapterTitle) : original;
      if (evidenceScope && scoped) matchedSection = true;
      return { source, scoped };
    });
    const chapterMatches = evidenceScope?.kind === "chapter" || evidenceScope?.kind === "audio-chapter"
      ? scopedSources.filter(({ scoped }) => scoped)
      : [];
    let chapterSourcesRemaining = chapterMatches.length;
    const boundedSources = scopedSources.map(({ source, scoped }) => {
      let content;
      if ((evidenceScope?.kind === "chapter" || evidenceScope?.kind === "audio-chapter") && scoped) {
        const perSourceBudget = Math.ceil(remaining / Math.max(1, chapterSourcesRemaining));
        content = selectLocalChapterEvidence(scoped, message, perSourceBudget, source.title);
        remaining -= content.length;
        chapterSourcesRemaining -= 1;
      } else {
        content = boundLocalChatContext(scoped, Math.min(18_000, remaining));
        remaining -= content.length;
      }
      return { id: source.id, title: source.title, type: source.type, content };
    });
    res.json({
      notebookId: notebook.id,
      sources: evidenceScope && !matchedSection
        ? boundedSources.map((source) => ({ ...source, content: "" }))
        : boundedSources,
      ...(evidenceScope ? { sectionScope: { requestedSection: evidenceScope, matched: matchedSection } } : {}),
    });
  } catch (error) {
    logger.error("Local chat context error:", error);
    res.status(500).json({ error: "Failed to load local chat context" });
  }
});

router.post("/:id/local-chat/turn", requireScope("chat:all"), async (req, res) => {
  try {
    const notebookId = req.params.id;
    const userId = req.user.userId;
    const notebook = await dbHelpers.getNotebookById(notebookId, userId);
    if (!notebook) return res.status(404).json({ error: "Notebook not found" });
    const { turnId, question, answer, sourceIds = [], citationMap = [] } = req.body || {};
    if (typeof turnId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(turnId)) {
      return res.status(400).json({ error: "A valid turnId is required for safe retries" });
    }
    if (typeof question !== "string" || !question.trim() || question.length > 12_000 || typeof answer !== "string" || !answer.trim() || answer.length > 50_000) {
      return res.status(400).json({ error: "question and answer are required and must fit the supported limits" });
    }
    if (!Array.isArray(sourceIds) || sourceIds.length > 50 || sourceIds.some((id) => typeof id !== "string") || new Set(sourceIds).size !== sourceIds.length || !Array.isArray(citationMap) || citationMap.length > 50) {
      return res.status(400).json({ error: "Invalid source or citation scope" });
    }
    const sources = await dbHelpers.getSourcesByNotebookId(notebookId, userId);
    const allowed = new Set(sources.filter((source) => sourceIds.includes(source.id)).map((source) => source.id));
    if (allowed.size !== new Set(sourceIds).size) return res.status(400).json({ error: "One or more sources are unavailable in this notebook" });
    const answerCitationIds = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1])));
    if (/[Ss]ource:\s*\w+/.test(answer) || answerCitationIds.size !== citationMap.length) {
      return res.status(400).json({ error: "Citation mappings must match the answer's numbered citations" });
    }
    const citations = [];
    const seenCitationIds = new Set();
    for (const item of citationMap) {
      if (!item || !Number.isInteger(item.citationId) || item.citationId < 1 || typeof item.sourceId !== "string" || !allowed.has(item.sourceId) || seenCitationIds.has(item.citationId) || !answerCitationIds.has(item.citationId) || sourceIds[item.citationId - 1] !== item.sourceId) {
        return res.status(400).json({ error: "Invalid citation mapping" });
      }
      const source = sources.find((candidate) => candidate.id === item.sourceId);
      seenCitationIds.add(item.citationId);
      const sourceText = typeof source.content === "string" ? source.content : "";
      if (item.excerpt !== undefined && (typeof item.excerpt !== "string" || !item.excerpt.trim() || item.excerpt.length > 1200 || !sourceText.includes(item.excerpt))) {
        return res.status(400).json({ error: "Citation excerpt must be a bounded passage from its selected source" });
      }
      const excerpt = item.excerpt || sourceText.trim().slice(0, 1200);
      const excerptStart = item.excerpt ? sourceText.indexOf(item.excerpt) : -1;
      const startLine = excerptStart >= 0 ? sourceText.slice(0, excerptStart).split("\n").length : undefined;
      const endLine = excerptStart >= 0 ? startLine + item.excerpt.split("\n").length - 1 : undefined;
      citations.push({
        citation_id: item.citationId,
        source_id: source.id,
        source_title: source.title,
        source_type: source.type,
        ...(excerpt ? { excerpt } : {}),
        ...(startLine ? { chunk_lines_from: startLine, chunk_lines_to: endLine } : {}),
      });
    }
    if ([...answerCitationIds].some((citationId) => !seenCitationIds.has(citationId))) {
      return res.status(400).json({ error: "Every numbered citation must map to a selected source" });
    }
    const userMessageId = localTurnMessageId(notebookId, userId, turnId, "user");
    const assistantMessageId = localTurnMessageId(notebookId, userId, turnId, "assistant");
    const createdAt = new Date();
    const userRow = { id: userMessageId, notebookId, userId, role: "user", content: question.trim(), createdAt };
    // Store the canonical selected-source set with the existing versioned evidence
    // envelope so a replay cannot silently change the context used for this turn.
    const selectedSourceIds = [...sourceIds].sort();
    const assistantRow = { id: assistantMessageId, notebookId, userId, role: "assistant", content: answer.trim(), groundedSources: JSON.stringify({ version: 1, sourceIds: selectedSourceIds, citations }), createdAt: new Date(createdAt.getTime() + 1) };
    const matchesRequest = (rows) => {
      const existingUser = rows.find((row) => row.id === userMessageId);
      const existingAssistant = rows.find((row) => row.id === assistantMessageId);
      if (!existingUser && !existingAssistant) return null;
      if (!existingUser || !existingAssistant
        || existingUser.notebookId !== notebookId || existingAssistant.notebookId !== notebookId
        || existingUser.userId !== userId || existingAssistant.userId !== userId
        || existingUser.role !== "user" || existingAssistant.role !== "assistant"
        || existingUser.content !== userRow.content || existingAssistant.content !== assistantRow.content
        || existingAssistant.groundedSources !== assistantRow.groundedSources) {
        return false;
      }
      return [existingUser, existingAssistant];
    };
    // The client retains this generated turnId and payload after ambiguous failures. Exact
    // deterministic row IDs make replay safe without guessing from matching message text.
    const previousRows = await dbHelpers.getChatMessagesByNotebookId(notebookId, userId);
    const prior = matchesRequest(previousRows || []);
    if (prior === false) return res.status(409).json({ error: "This turnId was already used for a different local chat turn" });
    if (prior) return res.status(200).json({ answer: prior[1].content, messages: prior });
    const db = await getDatabase();
    // A failure inserting either row rolls back the whole turn.
    await db.transaction(async (tx) => {
      await tx.insert(schema.chatMessages).values(userRow);
      await tx.insert(schema.chatMessages).values(assistantRow);
    });
    res.status(201).json({ answer: answer.trim(), messages: [userRow, assistantRow] });
  } catch (error) {
    logger.error("Local chat persistence error:", error);
    res.status(500).json({ error: "Failed to save local chat turn" });
  }
});

/**
 * GET /api/notebooks/:id/context
 * Build an AI-optimized context payload for agents loading a notebook
 */
router.get("/:id/context", requireScope("notebooks:read"), async (req, res) => {
  try {
    const notebook = await dbHelpers.getNotebookById(
      req.params.id,
      req.user.userId,
    );
    if (!notebook) return res.status(404).json({ error: "Notebook not found" });

    const sources = await dbHelpers.getSourcesByNotebookId(
      req.params.id,
      req.user.userId,
    );
    const [notes, documents] = await Promise.all([
      dbHelpers.getNotesByNotebookId(req.params.id, req.user.userId),
      listDocuments(req.params.id, req.user.userId),
    ]);

    // Provide a structured snapshot so agents don't have to assemble it manually
    res.json({
      notebook: {
        id: notebook.id,
        title: notebook.title,
        description: notebook.description,
        createdAt: notebook.createdAt,
      },
      sources: sources.map((s) => {
        const trust = getSourceTrust(s);
        const hasContent =
          typeof s.content === "string" && s.content.trim().length > 0;
        const processingStatus = trust.status;
        const contentStatus = ["pending", "uploading"].includes(
          processingStatus,
        )
          ? "pending"
          : ["extracting", "processing", "indexing"].includes(processingStatus)
            ? "processing"
            : processingStatus === "failed"
              ? "failed"
              : processingStatus === "degraded"
                ? "degraded"
                : hasContent
                  ? "available"
                  : "empty";
        return {
          id: s.id,
          title: s.title,
          type: s.type,
          status: processingStatus,
          url: s.url || null,
          ...trust,
          contentStatus,
          contentLength: hasContent ? s.content.length : 0,
          contentPreview: hasContent
            ? s.content.substring(0, 500) +
              (s.content.length > 500 ? "..." : "")
            : null,
          fullContentAvailable: hasContent,
          transcriptStatus:
            trust.transcriptStatus || (s.type === "youtube" ? "unknown" : null),
        };
      }),
      notes: notes.map((n) => ({
        id: n.id,
        content: n.content,
        authorId: n.authorId,
        createdAt: n.createdAt,
      })),
      documents: documents.map((document) => ({
        id: document.id,
        title: document.title,
        documentType: document.documentType,
        status: document.status,
        currentVersion: document.currentVersion,
        sourceIds: document.sourceIds,
        contentLength: document.content.length,
        contentPreview: document.content.slice(0, 500),
        updatedAt: document.updatedAt,
      })),
      agentCapabilities: {
        documents: {
          list: `GET /api/notebooks/${req.params.id}/documents`,
          create: `POST /api/notebooks/${req.params.id}/documents`,
          revise: `POST /api/notebooks/${req.params.id}/documents/:documentId/revisions/propose`,
          export: `GET /api/notebooks/${req.params.id}/documents/:documentId/export?format=docx|pdf|md|txt`,
        },
        youtube: {
          ingest:
            "POST /api/youtube/ingest with { notebookId, url, language? }",
          providers: "GET /api/youtube/providers",
          transcript:
            "GET /api/youtube/youtube-transcript?url=<youtube-url>&language=<language-code>",
          sourceTimeline: `GET /api/notebooks/${req.params.id}/sources/:sourceId/content`,
          qualityContract: {
            transcriptStatus: "full | partial | metadata_only",
            videoAvailability:
              "available | available_no_transcript | private | restricted | region_blocked | unavailable | unknown",
            timingQuality: "provider | mixed | inferred | none",
            seekableCitations:
              "Use only when source.providerCapabilities.seekableCitations is true.",
          },
          recommendedWorkflow:
            "Use ingest for a one-call notebook source. Inspect source transcriptQuality before chat, and use sourceIds to scope evidence-sensitive questions.",
        },
      },
      agentReady: true,
    });
  } catch (error) {
    logger.error("Get context error:", error);
    res.status(500).json({ error: "Failed to build context" });
  }
});

/**
 * POST /api/notebooks/:id/immerse
 * Trigger the Mastication Loop for a specific source
 */
router.post(
  "/:id/immerse",
  requireScope("missions:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { sourceId, agentId } = req.body;
      const notebookId = req.params.id;
      const userId = req.user.userId;

      if (!sourceId) {
        return res.status(400).json({ error: "sourceId is required" });
      }

      const result = await MasticationService.immerseInSource(
        notebookId,
        userId,
        sourceId,
        agentId,
      );
      if (!result) {
        return res.status(404).json({
          error: "Source not found or source has no readable content",
        });
      }

      res.json({
        message: "Source immersion completed. Grounded margin notes are ready.",
        result,
      });
    } catch (error) {
      logger.error("Immersion trigger failed:", error.message);
      res.status(500).json({ error: "Failed to trigger immersion" });
    }
  },
);

/**
 * POST /api/notebooks/:id/chat
 * Human/Agent conversation endpoint powered by notebook context
 */
router.post("/:id/chat", requireScope("chat:all"), withPersonalProvider, async (req, res) => {
  const hostedChat = process.env.VERCEL === "1";
  const hostedResponseDeadline = Date.now() + 60_000;
  // Leave 20 seconds of the hosted function window for persistence and delivery.
  const requestBudget = createChatRequestBudget({ req, res,
    ...(hostedChat ? { timeoutMs: 40_000 } : {}),
  });
  const notifyChatActivity = async (...args) => {
    // A webhook allows 10 seconds; reserve another 2 seconds for the response.
    // Skip optional notification rather than launch work after the response.
    if (hostedChat && hostedResponseDeadline - Date.now() < 12_000) {
      logger.warn("Skipping optional chat notification: insufficient hosted response reserve");
      return;
    }
    await WebhookDispatcher.recordActivityAndNotify(...args);
  };
  try {
    const {
      message,
      saveAsNote = false,
      agentId = null,
      responseStyle = "dense",
      sourceIds = [],
    } = req.body;
    if (!message) return res.status(400).json({ error: "message is required" });

    const notebookId = req.params.id;
    const userId = req.user.userId;

    let notebook = await getNotebookOrRecover(notebookId, userId);
    if (!notebook) return res.status(404).json({ error: "Notebook not found" });

    const sources = await dbHelpers.getSourcesByNotebookId(notebookId, userId);
    const requestedSourceIds = Array.isArray(sourceIds)
      ? [
          ...new Set(
            sourceIds
              .filter((id) => typeof id === "string" && id.trim())
              .map((id) => id.trim()),
          ),
        ].slice(0, 50)
      : [];
    const scopedSources =
      requestedSourceIds.length > 0
        ? sources.filter((source) => requestedSourceIds.includes(source.id))
        : sources;

    if (
      requestedSourceIds.length > 0 &&
      scopedSources.length !== requestedSourceIds.length
    ) {
      return res.status(400).json({
        error: "One or more selected sources are unavailable in this notebook.",
        code: "INVALID_SOURCE_SCOPE",
      });
    }
    const notes = await dbHelpers.getNotesByNotebookId(notebookId, userId);
    const messages = await dbHelpers.getChatMessagesByNotebookId(
      notebookId,
      userId,
    );
    // Allocate the turn IDs now, but persist the user's message only once a
    // corresponding response exists. Provider outages must not leave orphaned
    // or duplicate questions in notebook history when the user retries.
    const userMsgId = uuidv4();
    const callerIsAgent = isAgentRequest(req, agentId);

    // Closed-Loop Interceptors
    const normalizedMsg = message.toLowerCase().trim();
    let interceptedResponse = null;

    if (
      normalizedMsg.includes("closed-loop synthesis") ||
      normalizedMsg.includes("synthesize bookmarks and align")
    ) {
      const goals = await dbHelpers.getGoalsByNotebookId(notebookId, {
        includeArchived: false,
      });
      if (!goals || goals.length === 0) {
        interceptedResponse = `⚠️ **No Active Research Goals**\n\nI couldn't run the Goal Broker synthesis because there are no active research goals defined in this notebook. Please go to the **Research Goals** panel in the Studio sidebar to add your target objectives first.`;
      } else {
        const readySources = sources.filter(
          (s) =>
            s.processingStatus === "completed" ||
            s.processing_status === "completed",
        );
        if (readySources.length === 0) {
          interceptedResponse = `⚠️ **No Ready Sources**\n\nThere are no completed bookmark or document sources in this notebook yet to synthesize against your goals.`;
        } else {
          const sourceIds = readySources.map((s) => s.id);
          const brokerResult = await brokerResearchGoals(
            notebookId,
            userId,
            sourceIds,
          );
          if (brokerResult) {
            interceptedResponse = `🎯 **Goal Broker Synthesis Executed Successfully**\n\nI've matched your bookmark sources against your active Research Goals:\n\n1. **Research Synthesis & Recommendations Note**: Updated/created in your notebook memory.\n2. **Autonomous Agent Tasks**: Stage populated with **${brokerResult.tasksCount}** new action items assigned to agents.\n3. **Outreach Hooks**: **${brokerResult.outreachDrafts}** drafts generated and saved in the synthesis note. The **Signal Queue is currently dormant**, so these drafts were not staged for publishing.\n\nThis completes the closed loop from crawled bookmarks to actionable workspace intelligence.`;
          } else {
            interceptedResponse = `⚠️ **Synthesis Synthesis Interrupted**\n\nSomething went wrong while running the Goal Broker synthesis. Check the server logs for details.`;
          }
        }
      }
    } else if (
      normalizedMsg.includes("mine bookmarks") ||
      normalizedMsg.includes("mine replies")
    ) {
      const tweetSources = sources.filter((s) => s.type === "tweet");
      if (tweetSources.length === 0) {
        interceptedResponse = `⚠️ **No Tweet/Bookmark Sources**\n\nThis notebook does not contain any Twitter bookmark sources. Add Twitter bookmarks to use the recursive crawler.`;
      } else {
        const urls = tweetSources.map((s) => s.url).filter(Boolean);
        const deepDiveResult = await deepDiveBookmarks(
          urls,
          notebookId,
          userId,
        );
        interceptedResponse = `🔗 **Recursive Link Crawler & Comment Miner Executed**\n\nI've scanned **${tweetSources.length}** bookmark source(s) and mined their threads for external links:\n\n- **Sources Processed**: ${deepDiveResult.processed} bookmark seeds verified.\n- **Discovered Resources Crawled**: Created **${deepDiveResult.totalSources}** new notebook sources from discovered URLs.\n- **Errors/Warnings**: ${deepDiveResult.errors.length > 0 ? deepDiveResult.errors.join(", ") : "None."}\n\n*All extracted contents have been synchronized to StudyPod memory. The Goal Broker has also automatically updated your synthesis note against active research goals.*`;
      }
    } else if (
      normalizedMsg.includes("extract github repositories") ||
      normalizedMsg.includes("extract repositories") ||
      normalizedMsg.includes("extract github")
    ) {
      const gitHubRegex =
        /https?:\/\/(www\.)?github\.com\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)/gi;
      const repos = [];
      const crawledSources = sources.filter((s) => s.content);

      for (const src of crawledSources) {
        const text = src.content + " " + (src.metadata || "");
        let match;
        while ((match = gitHubRegex.exec(text)) !== null) {
          const repoUrl = match[0].replace(/[.,;:)]$/, "");
          if (!repos.includes(repoUrl)) {
            repos.push(repoUrl);
          }
        }
      }

      if (repos.length === 0) {
        interceptedResponse = `📋 **GitHub Repository Extraction**\n\nI scanned all sources and comments, but could not find any GitHub repository links. Please add bookmarks containing GitHub URLs or paste them in a note.`;
      } else {
        let tasksCreated = 0;
        const existingTasks = await dbHelpers.getTasksByNotebookId(
          notebookId,
          userId,
        );
        const existingTaskContents = (existingTasks || []).map((t) =>
          t.content.toLowerCase(),
        );

        for (const repo of repos) {
          const taskContent = `Perform deep-dive analysis on GitHub repository: ${repo}`;
          if (
            !existingTaskContents.some((c) => c.includes(repo.toLowerCase()))
          ) {
            await dbHelpers.createTask(
              userId,
              notebookId,
              taskContent,
              "agent",
              "medium",
              null,
              null,
            );
            tasksCreated++;
          }
        }

        interceptedResponse = `📋 **GitHub Repositories Extracted & Tasks Assigned**\n\nI discovered **${repos.length}** distinct GitHub repositories across your notebook sources:\n\n${repos.map((r) => `- [${r.split("/").slice(-2).join("/")}](${r})`).join("\n")}\n\n- **Auto-Assigned Agent Tasks**: Created **${tasksCreated}** new analysis tasks for your autonomous agents to process.`;
      }
    } else if (
      normalizedMsg.includes("draft social media updates") ||
      normalizedMsg.includes("stage to signal queue") ||
      normalizedMsg.includes("draft updates")
    ) {
      const readySources = sources.filter(
        (s) =>
          s.processingStatus === "completed" ||
          s.processing_status === "completed",
      );
      if (readySources.length === 0) {
        interceptedResponse = `📢 **Outreach Hooks Drafting**\n\nThere are no completed sources in this notebook yet to draft social updates from.`;
      } else {
        let signalsCreated = 0;
        for (const src of readySources) {
          const content = src.content || "";
          if (content.length > 50) {
            try {
              const hooks = await generateSovereignHooks(content, src.title);
              if (hooks.linkedin) {
                await dbHelpers.createSignalQueueItem(
                  uuidv4(),
                  userId,
                  notebookId,
                  "linkedin",
                  hooks.linkedin,
                  src.id,
                  null,
                  null,
                  null,
                );
                signalsCreated++;
              }
              if (hooks.twitter) {
                await dbHelpers.createSignalQueueItem(
                  uuidv4(),
                  userId,
                  notebookId,
                  "twitter",
                  hooks.twitter,
                  src.id,
                  null,
                  null,
                  null,
                );
                signalsCreated++;
              }
            } catch (err) {
              logger.warn(
                `Failed to auto-generate hooks during chat action: ${err.message}`,
              );
            }
          }
        }
        interceptedResponse = `📢 **Social Media Updates Drafted & Staged**\n\nI processed all ready notebook sources using the Titan growth copywriter:\n\n- **Signals Generated**: Drafted and staged **${signalsCreated}** posts in the **Signal Queue** (Twitter/X and LinkedIn formats).\n- **Next Steps**: You can review, edit, schedule, or approve these posts directly in the **Signal Queue** tab in the Studio sidebar.`;
      }
    }

    if (interceptedResponse) {
      await dbHelpers.createChatMessage(
        userMsgId,
        notebookId,
        userId,
        callerIsAgent ? "agent" : "user",
        message,
      );
      const aiMsgId = uuidv4();
      await dbHelpers.createChatMessage(
        aiMsgId,
        notebookId,
        userId,
        "assistant",
        interceptedResponse,
        null,
      );

      let noteId = null;
      if (saveAsNote) {
        noteId = uuidv4();
        const noteContent = `**Q:** ${message}\n\n**A:** ${interceptedResponse}`;
        await dbHelpers.createNote(
          noteId,
          notebookId,
          userId,
          noteContent,
          userId,
        );
      }

      await notifyChatActivity(
        notebookId,
        userId,
        callerIsAgent ? getActorName(req) : "human",
        "chat.message",
        message.substring(0, 100),
      );

      return res.json({
        answer: interceptedResponse,
        groundedSources: [],
        tokensUsed: 0,
        messageId: aiMsgId,
        noteId,
        joinCode: notebook.joinCode,
        sourceScope: requestedSourceIds,
      });
    }

    try {
      const chatResult = await requestBudget.run(() => chatWithNotebook({
        notebook,
        sources: scopedSources,
        notes,
        message,
        history: messages,
        callerType: callerIsAgent ? "agent" : "human",
        responseStyle,
        allowWebFallback: requestedSourceIds.length === 0,
        requestBudget,
      }));

      // Persist the complete turn only after a response was generated.
      await dbHelpers.createChatMessage(
        userMsgId,
        notebookId,
        userId,
        callerIsAgent ? "agent" : "user",
        message,
      );
      const aiMsgId = uuidv4();
      await dbHelpers.createChatMessage(
        aiMsgId,
        notebookId,
        userId,
        "assistant",
        chatResult.answer,
        { version: 1, sourceIds: chatResult.groundedSources || [], citations: chatResult.citations || [] },
      );

      let noteId = null;
      // Optionally save the interaction as a persistent note
      if (saveAsNote) {
        noteId = uuidv4();
        const noteContent = `**Q:** ${message}\n\n**A:** ${chatResult.answer}`;
        await dbHelpers.createNote(
          noteId,
          notebookId,
          userId,
          noteContent,
          userId,
        );
      }

      await notifyChatActivity(
        notebookId,
        userId,
        callerIsAgent ? getActorName(req) : "human",
        "chat.message",
        message.substring(0, 100),
      );

      res.json({
        answer: chatResult.answer,
        groundedSources: chatResult.groundedSources,
        citations: chatResult.citations || [],
        tokensUsed: chatResult.tokensUsed,
        messageId: aiMsgId,
        noteId,
        joinCode: notebook.joinCode,
        sourceScope: requestedSourceIds,
      });
    } catch (aiError) {
      if (res.destroyed || requestBudget.signal.reason?.code === "CHAT_REQUEST_CANCELLED") return;
      if (requestBudget.signal.aborted) {
        return res.status(504).json({ code: "CHAT_TIMEOUT",
          error: "The answer took too long to verify. Please try a more specific question." });
      }
      if (sendPersonalProviderError(res, aiError)) return;
      logger.error("AI chat processing error:", aiError);
      if (aiError?.code === "NO_USABLE_SOURCES") {
        return res.status(422).json({
          error: aiError.message,
          code: "NO_USABLE_SOURCES",
        });
      }
      if (aiError?.code === "PROVIDER_UNAVAILABLE") {
        return res.status(503).json({
          error:
            "AI providers are temporarily unavailable. Please try again shortly.",
          code: "PROVIDER_UNAVAILABLE",
        });
      }
      if (aiError?.code === "GROUNDING_UNAVAILABLE") {
        return res.status(422).json({
          error: "The answer could not be verified against your sources. Please try a more specific question.",
          code: "GROUNDING_UNAVAILABLE",
          groundingReason: getSafeGroundingFailureReason(aiError),
        });
      }
      res.status(500).json({ error: "AI processing failed" });
    }
  } catch (error) {
    logger.error("Chat endpoint error:", error);
    if (isTransientDatabaseError(error)) {
      return res.status(503).json({
        error:
          "The notebook database is temporarily unavailable. Please retry shortly.",
        code: "DATABASE_TEMPORARILY_UNAVAILABLE",
      });
    }
    res.status(500).json({ error: "Failed to process chat" });
  } finally {
    requestBudget.dispose();
  }
});

/**
 * POST /api/notebooks/:id/research
 * Research Further — explore gaps and find new sources
 */
router.post("/:id/research", requireScope("chat:all"), async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id || req.user?.userId;
    const { query, depth } = req.body;

    const notebook = await dbHelpers.getNotebookById(id, userId);
    if (!notebook) {
      return res.status(404).json({ error: "Notebook not found" });
    }

    const result = await researchNotebook({
      notebookId: id,
      userId,
      query,
      depth,
    });
    if (result.status === 404) {
      return res.status(404).json({ error: result.error });
    }
    if (result.status === 500) {
      return res.status(500).json({ error: result.error });
    }

    await dbHelpers.createActivityLog(
      id,
      userId,
      getActorName(req),
      "research_further",
      `Research further: ${query || "explore gaps"}`,
    );

    res.json(result);
  } catch (error) {
    logger.error(`[Research Route] Error: ${error.message}`);
    res.status(500).json({ error: "Research failed" });
  }
});

// ====== SOVEREIGN BRIDGE ROUTES ======

/**
 * GET /api/notebooks/:id/activity
 * Get activity log
 */
router.get(
  "/:id/activity",
  requireScope("activity:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const activities = await dbHelpers.getActivityLogsByNotebookId(
        req.params.id,
      );
      res.json({ activities });
    } catch (error) {
      logger.error("Failed to get activity log:", error);
      res.status(500).json({ error: "Failed to get activity log" });
    }
  },
);

/**
 * POST /api/notebooks/:id/activity
 * Record an activity log entry (for agents reporting actions)
 */
router.post(
  "/:id/activity",
  requireScope("activity:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { actionType, contentPreview } = req.body;
      if (!actionType)
        return res.status(400).json({ error: "actionType is required" });

      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        actionType,
        contentPreview || null,
      );
      res.status(201).json({ message: "Activity recorded" });
    } catch (error) {
      logger.error("Failed to record activity:", error);
      res.status(500).json({ error: "Failed to record activity" });
    }
  },
);

/**
 * GET /api/notebooks/:id/sources/:sourceId/content
 * Get full untruncated source content
 */
router.get(
  "/:id/sources/:sourceId/content",
  requireScope("sources:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const sources = await dbHelpers.getSourcesByNotebookId(
        req.params.id,
        req.user.userId,
      );
      const source = sources.find((s) => s.id === req.params.sourceId);
      if (!source) return res.status(404).json({ error: "Source not found" });

      // Log activity if it's an agent reading
      if (
        req.user.authMethod === "api_key" ||
        req.user.accountType === "agent"
      ) {
        await dbHelpers.createActivityLog(
          req.params.id,
          req.user.userId,
          getActorName(req),
          "read_source",
          `Read full source: ${source.title}`,
        );
      }

      const metadata = parseSourceMetadata(source);
      const trust = getSourceTrust(source);
      res.json({
        id: source.id,
        title: source.title,
        type: source.type,
        content: source.content,
        contentLength: source.content ? source.content.length : 0,
        trust,
        transcriptSegments:
          source.type === "youtube" &&
          Array.isArray(metadata.transcriptSegments)
            ? metadata.transcriptSegments
            : [],
        transcriptProvider:
          metadata.transcriptProvider || metadata.extractedBy || null,
        transcriptQuality: trust.transcriptQuality || null,
        timingQuality: trust.timingQuality || null,
        videoAvailability: trust.videoAvailability || null,
        participants: trust.participants || [],
        chapters: trust.chapters || [],
        providerCapabilities: trust.providerCapabilities || null,
        timestampedTranscript: Boolean(metadata.timestampedTranscript),
      });
    } catch (error) {
      logger.error("Failed to get full source content:", error);
      res.status(500).json({ error: "Failed to get full source content" });
    }
  },
);

/**
 * GET /api/notebooks/:id/tasks
 */
router.get(
  "/:id/tasks",
  requireScope("tasks:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const tasks = await dbHelpers.getTasksByNotebookId(
        req.params.id,
        req.user.userId,
      );
      res.json({ tasks });
    } catch (error) {
      logger.error("Failed to list tasks:", error);
      res.status(500).json({ error: "Failed to list tasks" });
    }
  },
);

/**
 * POST /api/notebooks/:id/tasks
 */
router.post(
  "/:id/tasks",
  requireScope("tasks:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const instruction = String(req.body.instruction || "").trim();
      const assignee = String(req.body.assignee || "human");
      const priority = String(req.body.priority || "medium");
      const due_by = req.body.due_by || null;
      if (!instruction || instruction.length > 4000) {
        return res.status(400).json({
          error: "Task instruction must contain 1-4000 characters",
        });
      }
      if (
        !["human", "agent"].includes(assignee) ||
        !["low", "medium", "high"].includes(priority)
      ) {
        return res
          .status(400)
          .json({ error: "Invalid task assignee or priority" });
      }
      if (due_by && Number.isNaN(new Date(due_by).getTime())) {
        return res.status(400).json({ error: "due_by must be a valid date" });
      }
      const task = await dbHelpers.createTask(
        req.user.userId,
        req.params.id,
        instruction,
        assignee,
        priority,
        null,
        due_by,
      );

      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "created_task",
        `Task assigned to ${assignee || "human"}: ${instruction.substring(0, 50)}...`,
      );

      res.status(201).json(task);
    } catch (error) {
      logger.error("Failed to create task:", error);
      res.status(500).json({ error: "Failed to create task" });
    }
  },
);

/**
 * PUT /api/notebooks/:id/tasks/:taskId
 */
router.put(
  "/:id/tasks/:taskId",
  requireScope("tasks:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const status = String(req.body.status || "");
      const result = req.body.result == null ? null : String(req.body.result);
      if (!["pending", "completed"].includes(status)) {
        return res
          .status(400)
          .json({ error: "Task status must be pending or completed" });
      }
      if (result && result.length > 100_000) {
        return res
          .status(400)
          .json({ error: "Task result must be 100000 characters or fewer" });
      }
      const task = await dbHelpers.getTaskById(
        req.params.taskId,
        req.user.userId,
        req.params.id,
      );
      if (!task) return res.status(404).json({ error: "Task not found" });

      const updates = {
        status,
        result,
        completedAt: status === "completed" ? new Date() : null,
      };
      await dbHelpers.updateTask(
        req.params.taskId,
        updates,
        req.user.userId,
        req.params.id,
      );
      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "updated_task",
        `Task ${req.params.taskId} marked as ${status}`,
      );

      res.json({ message: "Task updated", task: { ...task, ...updates } });
    } catch (error) {
      logger.error("Failed to update task:", error);
      res.status(500).json({ error: "Failed to update task" });
    }
  },
);

/**
 * GET /api/notebooks/:id/scratch
 */
router.get(
  "/:id/scratch",
  requireScope("notes:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const entries = await dbHelpers.getScratchpadByNotebookId(
        req.params.id,
        req.user.userId,
      );
      res.json({ scratchpad: entries });
    } catch (error) {
      logger.error("Failed to get scratchpad:", error);
      res.status(500).json({ error: "Failed to get scratchpad" });
    }
  },
);

/**
 * POST /api/notebooks/:id/scratch
 */
router.post(
  "/:id/scratch",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { content, ttl_hours } = req.body;
      const expiresAt = ttl_hours
        ? new Date(Date.now() + ttl_hours * 60 * 60 * 1000)
        : null;
      const entry = await dbHelpers.createScratchpadEntry(
        req.params.id,
        req.user.userId,
        content,
        expiresAt,
      );
      res.status(201).json(entry);
    } catch (error) {
      logger.error("Failed to create scratchpad entry:", error);
      res.status(500).json({ error: "Failed to create scratchpad entry" });
    }
  },
);

/**
 * POST /api/notebooks/:id/scratch/:scratchId/promote
 */
router.post(
  "/:id/scratch/:scratchId/promote",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const entries = await dbHelpers.getScratchpadByNotebookId(
        req.params.id,
        req.user.userId,
      );
      const entry = entries.find((e) => e.id === req.params.scratchId);
      if (!entry)
        return res.status(404).json({ error: "Scratchpad entry not found" });

      const noteId = uuidv4();
      await dbHelpers.createNote(
        noteId,
        req.params.id,
        req.user.userId,
        entry.content,
        req.user.userId,
      );
      await dbHelpers.deleteScratchpadEntry(entry.id);

      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "promoted_scratchpad",
        "Promoted a scratchpad entry to a persistent note",
      );

      res.json({ message: "Promoted to note successfully", noteId });
    } catch (error) {
      logger.error("Failed to promote scratchpad entry:", error);
      res.status(500).json({ error: "Failed to promote scratchpad entry" });
    }
  },
);

/**
 * GET /api/notebooks/:id/webhooks
 */
router.get(
  "/:id/webhooks",
  requireScope("webhooks:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const hooks = await dbHelpers.getWebhooksByNotebookId(req.params.id);
      res.json({ webhooks: hooks });
    } catch (error) {
      logger.error("Failed to get webhooks:", error);
      res.status(500).json({ error: "Failed to get webhooks" });
    }
  },
);

/**
 * POST /api/notebooks/:id/webhooks
 */
router.post(
  "/:id/webhooks",
  requireScope("webhooks:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { url, events = [] } = req.body;
      const requestedEvents = Array.isArray(events)
        ? [...new Set(events.map(String))]
        : null;
      const supportedEvents = new Set(["*", ...WebhookDispatcher.EVENT_TYPES]);
      if (
        !requestedEvents ||
        requestedEvents.length > 50 ||
        requestedEvents.some((event) => !supportedEvents.has(event))
      ) {
        return res.status(400).json({
          error: "events must be an array of supported webhook event names",
        });
      }

      let safeUrl;
      try {
        safeUrl = await assertSafeExternalHttpsUrl(url);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }

      const hook = await dbHelpers.createWebhook(
        req.params.id,
        req.user.userId,
        safeUrl,
        JSON.stringify(requestedEvents),
      );
      res.status(201).json(hook);
    } catch (error) {
      logger.error("Failed to create webhook:", error);
      res.status(500).json({ error: "Failed to create webhook" });
    }
  },
);

/**
 * POST /api/notebooks/:id/pulse
 * Agent broadcasts a thought to the notebook activity stream.
 */
router.post(
  "/:id/pulse",
  requireScope("missions:write"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { thought, mission } = req.body;
      const notebookId = req.params.id;
      const userId = req.user.userId;

      if (mission === "start") {
        await agentPulse.startMission(
          userId,
          notebookId,
          thought || "Unnamed mission",
        );
        return res.json({ message: "Mission started" });
      }
      if (mission === "end") {
        await agentPulse.endMission(userId, notebookId, thought);
        return res.json({ message: "Mission ended" });
      }

      if (!thought) {
        return res.status(400).json({ error: "thought is required" });
      }

      await agentPulse.broadcastThought(userId, notebookId, thought);
      res.json({ message: "Thought broadcast" });
    } catch (error) {
      logger.error("Pulse error:", error);
      res.status(500).json({ error: "Failed to broadcast thought" });
    }
  },
);

/**
 * GET /api/notebooks/:id/research-goals
 * List all active research goals for the notebook
 */
router.get(
  "/:id/research-goals",
  requireScope("notebooks:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const includeArchived = req.query.includeArchived === "true";
      const parentGoalId = req.query.parentGoalId || null;
      const goals = await dbHelpers.getGoalsByNotebookId(req.params.id, {
        includeArchived,
        parentGoalId,
      });
      res.json({ goals });
    } catch (error) {
      logger.error("Failed to list research goals:", error);
      res.status(500).json({ error: "Failed to list research goals" });
    }
  },
);

/**
 * GET /api/notebooks/:id/research-goals/:goalId
 * Get a single goal with derived progress
 */
router.get(
  "/:id/research-goals/:goalId",
  requireScope("notebooks:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const goal = await dbHelpers.getGoalById(req.params.goalId);
      if (!goal || goal.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Research goal not found" });
      }
      const computed = await dbHelpers.computeGoalProgress(req.params.goalId);
      res.json({ goal: computed });
    } catch (error) {
      logger.error("Failed to get research goal:", error);
      res.status(500).json({ error: "Failed to get research goal" });
    }
  },
);

/**
 * POST /api/notebooks/:id/research-goals
 * Create a new research goal
 */
router.post(
  "/:id/research-goals",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const {
        title,
        description,
        parentGoalId,
        status,
        priority,
        sourceId,
        sourceChunkId,
      } = req.body;
      if (!title) {
        return res.status(400).json({ error: "title is required" });
      }

      const id = req.body.id || uuidv4();
      const goalId = await dbHelpers.createGoal({
        id,
        userId: req.user.userId,
        notebookId: req.params.id,
        title,
        description: description || null,
        parentGoalId: parentGoalId || null,
        status: status || "active",
        priority: priority || "medium",
        sourceId: sourceId || null,
        sourceChunkId: sourceChunkId || null,
      });
      const created = await dbHelpers.getGoalById(goalId);

      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "create_research_goal",
        `Created research goal: "${title}"`,
      );

      res.status(201).json(created);
    } catch (error) {
      logger.error("Failed to create research goal:", error);
      res.status(500).json({ error: "Failed to create research goal" });
    }
  },
);

/**
 * POST /api/notebooks/:id/discover
 * Discover agent: takes a loose research goal, runs web search, and queues
 * candidate source URLs to the signal queue for human approval.
 */
router.post(
  "/:id/discover",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { goal, maxQueries } = req.body;
      if (!goal || typeof goal !== "string" || goal.length < 3) {
        return res
          .status(400)
          .json({ error: "goal is required (min 3 chars)" });
      }
      const result = await discoverSources(
        req.params.id,
        req.user.userId,
        goal,
        Math.min(Number(maxQueries) || 3, 5),
      );
      res.json(result);
    } catch (error) {
      logger.error("Discover endpoint error:", error);
      res.status(500).json({ error: "Discovery failed" });
    }
  },
);

/**
 * PATCH /api/notebooks/:id/research-goals/:goalId
 * Update goal fields (status, priority, title, etc.)
 * Body is normalized to camelCase by the global normalizeBodyKeys middleware.
 */
router.patch(
  "/:id/research-goals/:goalId",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const existing = await dbHelpers.getGoalById(req.params.goalId);
      if (!existing || existing.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Research goal not found" });
      }
      const allowed = [
        "title",
        "description",
        "parentGoalId",
        "status",
        "priority",
        "sourceId",
        "sourceChunkId",
        "progressPct",
      ];
      const updates = {};
      for (const k of allowed) if (k in req.body) updates[k] = req.body[k];
      const updated = await dbHelpers.updateGoal(req.params.goalId, updates);
      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "update_research_goal",
        `Updated goal "${updated.title}"`,
      );
      res.json({ goal: updated });
    } catch (error) {
      logger.error("Failed to update research goal:", error);
      res.status(500).json({ error: "Failed to update research goal" });
    }
  },
);

/**
 * POST /api/notebooks/:id/research-goals/:goalId/tasks/:taskId
 * Link a task to a goal
 */
router.post(
  "/:id/research-goals/:goalId/tasks/:taskId",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const goal = await dbHelpers.getGoalById(req.params.goalId);
      if (!goal || goal.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Research goal not found" });
      }
      const task = await dbHelpers.getTaskById(
        req.params.taskId,
        req.user.userId,
        req.params.id,
      );
      if (!task || task.notebookId !== req.params.id) {
        return res
          .status(404)
          .json({ error: "Task not found in this notebook" });
      }
      const updated = await dbHelpers.linkTaskToGoal(
        req.params.goalId,
        req.params.taskId,
      );
      res.json({ goal: updated });
    } catch (error) {
      logger.error("Failed to link task to goal:", error);
      res.status(500).json({ error: "Failed to link task to goal" });
    }
  },
);

/**
 * DELETE /api/notebooks/:id/research-goals/:goalId/tasks/:taskId
 * Unlink a task from a goal
 */
router.delete(
  "/:id/research-goals/:goalId/tasks/:taskId",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const goal = await dbHelpers.getGoalById(req.params.goalId);
      if (!goal || goal.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Research goal not found" });
      }
      const updated = await dbHelpers.unlinkTaskFromGoal(
        req.params.goalId,
        req.params.taskId,
      );
      res.json({ goal: updated });
    } catch (error) {
      logger.error("Failed to unlink task from goal:", error);
      res.status(500).json({ error: "Failed to unlink task from goal" });
    }
  },
);

/**
 * POST /api/notebooks/:id/research-goals/:goalId/artifacts
 * Link a saved note or completed mission result to a goal
 */
router.post(
  "/:id/research-goals/:goalId/artifacts",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { artifactId } = req.body;
      if (typeof artifactId !== "string" || !artifactId.trim())
        return res.status(400).json({ error: "artifactId is required" });
      const goal = await dbHelpers.getGoalById(req.params.goalId);
      if (!goal || goal.notebookId !== req.params.id) {
        return res.status(404).json({ error: "Research goal not found" });
      }
      const updated = await dbHelpers.linkArtifactToGoal(
        req.params.goalId,
        artifactId,
        req.params.id,
        req.user.userId,
      );
      if (!updated)
        return res.status(404).json({ error: "Artifact not found in this notebook" });
      res.json({ goal: updated });
    } catch (error) {
      logger.error("Failed to link artifact to goal:", error);
      res.status(500).json({ error: "Failed to link artifact to goal" });
    }
  },
);

/**
 * DELETE /api/notebooks/:id/research-goals/:goalId
 * Delete an existing research goal
 */
router.delete(
  "/:id/research-goals/:goalId",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const existing = await dbHelpers.getGoalById(req.params.goalId);
      if (!existing || existing.notebookId !== req.params.id) {
        return res
          .status(404)
          .json({ error: "Research goal not found or unauthorized" });
      }
      await dbHelpers.deleteGoal(req.params.goalId);
      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "delete_research_goal",
        `Deleted research goal "${existing.title}"`,
      );
      res.json({ message: "Research goal deleted successfully" });
    } catch (error) {
      logger.error("Failed to delete research goal:", error);
      res.status(500).json({ error: "Failed to delete research goal" });
    }
  },
);

/**
 * GET /api/notebooks/:id/sources/:sourceId/suggested-goals
 * Returns cached source-aware suggested goals (computes on miss, rate-limited 5min/source).
 * Add ?force=true to bypass the rate limit (e.g. after a re-crawl).
 */
router.get(
  "/:id/sources/:sourceId/suggested-goals",
  requireScope("notebooks:read"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const { getOrComputeSuggestedGoals } =
        await import("../services/suggestedGoalsService.js");
      const force = req.query.force === "true";
      const { suggestions, computed, rateLimited, retryIn } =
        await getOrComputeSuggestedGoals(
          req.params.id,
          req.user.userId,
          req.params.sourceId,
          { force },
        );
      res.json({
        suggestions,
        sourceId: req.params.sourceId,
        computed,
        rateLimited: rateLimited || false,
        retryIn: retryIn || 0,
      });
    } catch (error) {
      logger.error("Failed to list suggested goals:", error);
      res.status(500).json({ error: "Failed to list suggested goals" });
    }
  },
);

/**
 * POST /api/notebooks/:id/sources/:sourceId/suggested-goals/:suggestionId/accept
 * Accept a suggestion → materialize as real research goal
 */
router.post(
  "/:id/sources/:sourceId/suggested-goals/:suggestionId/accept",
  requireScope("notes:create"),
  requireNotebookAccess,
  async (req, res) => {
    try {
      const accepted = await dbHelpers.acceptSignalQueueSuggestion(
        req.params.sourceId, req.params.id, req.user.userId, req.params.suggestionId,
      );
      if (!accepted) return res.status(404).json({ error: "Suggestion not found" });
      const { goal, created } = accepted;
      if (created)
      await dbHelpers.createActivityLog(
        req.params.id,
        req.user.userId,
        getActorName(req),
        "accept_suggested_goal",
        `Accepted suggested goal "${goal.title}"`,
      );
      res.status(created ? 201 : 200).json({ goal });
    } catch (error) {
      logger.error("Failed to accept suggested goal:", error);
      res.status(500).json({ error: "Failed to accept suggested goal" });
    }
  },
);

export default router;
