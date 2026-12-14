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

it("keeps nearby evidence for rare whole words amid repeated partial matches", () => {
  const filler = "The operator performed a complicated operation at the station. ".repeat(950);
  const clue = "The evening programme featured Carmen.\n" + noise.slice(0, 280) + "\nThe opera ended at midnight.";
  const result = selectRelevantContent(
    filler + "\n" + clue + "\n" + filler,
    "Which opera was performed at the station?",
    5000,
  );
  expect(result).toContain("Carmen");
  expect(result.length).toBeLessThanOrEqual(5000);
});

it("finds a base verb in a book and keeps a wrapped phrase intact", () => {
  const book = "Swimming at the club was popular. " + noise + "\nGo for a swim near the old\npier before dusk.\n" + noise;
  const result = selectRelevantContent(book, "Where did they go swimming?", 5000);
  expect(result).toContain("swim near the old\npier");
  expect(result.length).toBeLessThanOrEqual(5000);
});

it("links a subject and event to a later outcome without adding an unrelated ending", () => {
  const scene = "Mara brought her injured falcon to the clinic.\nThe falcon received treatment that morning.";
  const filler = "Rain fell softly against the window. ".repeat(160);
  const ending = "The falcon eventually recovered and flew away.";
  const book = noise + "\n" + scene + "\n" + filler + "\n" + ending + "\n" + noise;
  const query = "What happened to Mara's falcon after treatment?";
  const result = selectRelevantContent(book, query, 5000);
  expect(result).toContain(scene.split("\n")[1]);
  expect(result).toContain(ending);
  expect(result.length).toBeLessThanOrEqual(5000);
  const unrelated = book.replace(ending, "The ferry finally arrived in port.");
  expect(selectRelevantContent(unrelated, query, 5000)).not.toContain("ferry finally");
});
