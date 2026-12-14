import { describe, expect, it } from "vitest";
import { buildNotebookContext, selectRelevantContent } from "../services/aiChatService.js";

const noise = "A pilot waits near the pier for a vessel to arrive. ".repeat(600);
const passage = 'The pilot said "Wait here." "Why?" asked the sailor.\nThe tide rose (2.5 m).';
const content = noise + "\n" + passage + "\n" + noise;

describe("quoted book retrieval", () => {
  it.each([false, true])("keeps dialogue and line breaks intact (repair %s)", repair => {
    const { context } = buildNotebookContext(
      { title: "Literature" },
      [{ id: "one", type: "pdf", title: "The Harbour", content }],
      [],
      'Where does the author write "said "Wait here." "Why?" asked the sailor. The tide"?',
      { repair },
    );
    expect(context).toContain(passage);
    expect(context.split(passage)).toHaveLength(2);
    expect(context.length).toBeLessThanOrEqual(12000);
  });

  it("treats punctuation literally and keeps the original source casing", () => {
    const result = selectRelevantContent(content, "Find “SAILOR. The tide rose (2.5 m).”", 150);
    expect(result).toContain("sailor.\nThe tide rose (2.5 m).");
    expect(result.length).toBeLessThanOrEqual(150);
  });

  it("does not manufacture a quotation or exceed the excerpt budget", () => {
    const result = selectRelevantContent(content, 'Find ".*[never written]()"', 60);
    expect(result).not.toContain("never written");
    expect(result.length).toBeLessThanOrEqual(60);
  });
});
