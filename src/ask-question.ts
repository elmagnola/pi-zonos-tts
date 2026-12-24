// The ask_question tool takes either `{ question, options? }` or
// `{ questions: [{ question, options? }] }`. Only the question text is spoken;
// options are answer choices and stay silent.
export function extractAskQuestions(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const record = input as { question?: unknown; questions?: unknown };
  const questions: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.trim()) questions.push(value.trim());
  };
  if (Array.isArray(record.questions)) {
    for (const entry of record.questions) {
      if (typeof entry === "string") add(entry);
      else if (entry && typeof entry === "object") add((entry as { question?: unknown }).question);
    }
  }
  add(record.question);
  return questions;
}
