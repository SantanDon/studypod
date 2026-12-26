import { API_BASE_URL } from "@/config/api";

type Row = Record<string, unknown>;

function selectFields(row: Row, fields: string[]) {
  return Object.fromEntries(fields.filter(key => Object.prototype.hasOwnProperty.call(row, key)).map(key => [key, row[key]]));
}

// Never use a browser's guest cache as a fallback for a failed account export.
// An account file is a readable copy, not a guest restore file or a session backup.
export async function exportAccountNotebooks(accountId: string) {
  if (!accountId || accountId === "unknown") throw new Error("Sign in again to export.");
  const response = await fetch(`${API_BASE_URL}/user/export`, {
    credentials: "include", cache: "no-store", redirect: "error",
  });
  if (!response.ok) throw new Error("Account export unavailable.");
  const data = await response.json();
  if (data?.user?.id !== accountId || !Array.isArray(data.notebooks)) {
    throw new Error("Could not verify the active account.");
  }
  const notebooks = data.notebooks.map((book: Row) => {
    if (!book?.id || book.userId !== accountId) throw new Error("Unexpected notebook owner.");
    const records = (key: string, fields: string[]) => {
      const rows = book[key];
      if (!Array.isArray(rows)) throw new Error("Incomplete notebook.");
      return rows.map((row: Row) => {
        if (row?.notebookId !== book.id || (row.userId != null && row.userId !== accountId)) {
          throw new Error("Unexpected record owner.");
        }
        return selectFields(row, ["id", "notebookId", "createdAt", "updatedAt", ...fields]);
      });
    };
    return {
      ...selectFields(book, ["id", "title", "description", "exampleQuestions", "icon", "createdAt", "updatedAt"]),
      sources: records("sources", ["title", "type", "content", "url", "metadata"]),
      notes: records("notes", ["title", "content", "sourceId", "tags"]),
      chatMessages: records("chatMessages", ["role", "content", "groundedSources"]),
    };
  });
  return { format: "studypod-account-v1", exportedAt: data.exportedAt, notebooks };
}
