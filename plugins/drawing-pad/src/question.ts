import { NO_PICK, type Pick, type Question } from "./model.ts";
import type { Input } from "./send.ts";

/** Keep only what the host shows the learner. Never answer keys or plugin payloads. */
export function questionFor(input: Input): { question: Question; revealed: boolean } {
  const none = { context: "", mode: "text" as const, options: [], kind: "none" as const };
  if (input.type === "answer") {
    const { question } = input, tool = question.occurrence.toolName;
    const label = tool === "probe" ? "Probe" : tool === "recall" ? "Recall" : question.kind === "quiz" ? question.questionType === "predict" ? "Prediction" : "Check" : question.kind === "explain" ? "Explain" : "Question";
    return { revealed: input.revealed, question: { type: "answer", occurrence: { ...question.occurrence }, label, text: question.question, context: question.context ?? "", mode: question.mode, kind: question.kind,
      options: question.options.map(({ label, value, description }) => ({ label, value, ...(description ? { description } : {}) })) } };
  }
  if (input.type === "thinking" || input.type === "plugin-problem-submission")
    return { revealed: true, question: { ...none, type: input.type, occurrence: { ...input.problem.occurrence }, label: "Problem", text: input.problem.statement } };
  if (input.type === "plugin-question-answer") return { revealed: true, question: { ...none, type: input.type, occurrence: { ...input.question.occurrence }, label: input.question.label, text: input.question.label } };
  return { revealed: true, question: { ...none, type: "text", occurrence: null, label: "Free page", text: "" } };
}
/** Start from what is already chosen in the lesson. */
export function startingPick(input: Input): Pick {
  if (input.type !== "answer" || input.question.mode === "text") return NO_PICK;
  const { draft } = input;
  return { values: draft.values, dontKnow: draft.dontKnow, other: draft.otherSelected ? draft.other : null };
}
