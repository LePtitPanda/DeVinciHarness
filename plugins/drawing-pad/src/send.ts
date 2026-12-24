import type { PluginSessionViewContext, PluginSubmission } from "learnharness-plugin-api";
import { hasPick, occurrenceKey, splitAnswer, type Doc, type Page } from "./model.ts";
import type { Picture } from "./paint.ts";

/** answer/thinking/text go through the session control; attach rides a plugin-owned editor's own submission. */
export type Route = "answer" | "thinking" | "text" | "attach";
export type Input = PluginSessionViewContext["input"];
export type Submittable = Extract<PluginSubmission, { type: "text" | "thinking" | "answer" }>;
export function inputOccurrence(input: Input) {
  return input.type === "answer" || input.type === "plugin-question-answer" ? input.question.occurrence
    : input.type === "thinking" || input.type === "plugin-problem-submission" ? input.problem.occurrence : undefined;
}
/** Where a page goes now. An answered question's page becomes a normal message in its lesson. */
export function routeFor(doc: Doc, input: Input): { route: Route; followUp: boolean } | { blocked: string } {
  const now = inputOccurrence(input), mine = doc.question.occurrence;
  if (now && mine && occurrenceKey(now) === occurrenceKey(mine)) {
    if (input.type === "answer") return { route: "answer", followUp: false };
    if (input.type === "thinking") return { route: "thinking", followUp: false };
    return { route: "attach", followUp: false };
  }
  if (input.type === "text") return { route: "text", followUp: mine !== null };
  return { blocked: "Another question is waiting in this lesson. Answer it first, then send this page. It stays saved." };
}
export interface Part { id: "thinking" | "answer" | "content"; title: string; pages: Page[] }
/** What the AI gets, before it becomes pictures or text. */
export function partsFor(doc: Doc, pages: readonly Page[], route: Route): Part[] {
  const inked = pages.filter(page => page.strokes.length);
  if (!inked.length) return [];
  if (route === "text" || route === "thinking") return [{ id: "content", title: "Your page", pages: inked }];
  if (route === "attach" || doc.question.mode !== "text") return [{ id: "thinking", title: "Your thinking", pages: inked.map(page => ({ ...page, answer: null })) }];
  const { answer, rest } = splitAnswer(inked);
  if (!answer) return [{ id: "answer", title: "Your thinking and answer", pages: inked.map(page => ({ ...page, answer: null })) }];
  return [...(rest.length ? [{ id: "thinking" as const, title: "Your thinking", pages: rest }] : []), { id: "answer", title: "Your answer", pages: [answer] }];
}
export interface Sent { part: Part; images: readonly Picture[]; transcript?: string }
const join = (...parts: (string | undefined)[]) => parts.filter(part => part?.trim()).join("\n\n");
export const UNCIRCLED = "My thinking and my final answer are on the same page. I did not circle the answer.";
export const CIRCLED = "I circled my final answer in gold and labelled it Answer. The rest is my thinking.";
const transcribed = (value?: string) => value?.trim() ? `[Transcribed from my handwriting]\n${value.trim()}` : "";

export function pickText(doc: Doc): string {
  const { question, pick } = doc;
  if (pick.dontKnow) return "I don't know";
  return [...question.options.filter(option => pick.values.includes(option.value)).map(option => option.label), ...(pick.other?.trim() ? [pick.other.trim()] : [])].join("; ");
}
export function blockedReason(doc: Doc, parts: readonly Part[], route: Route): string | undefined {
  if (route === "answer" && doc.question.mode !== "text") return hasPick(doc.pick) ? undefined : "Choose an option in the question bar first.";
  return parts.length ? undefined : "Write something first.";
}
export function compose(doc: Doc, route: "answer" | "thinking" | "text", followUp: boolean, sent: readonly Sent[], input: Input, confidence?: number): Submittable {
  const find = (id: Part["id"]) => sent.find(item => item.part.id === id);
  if (route === "answer") {
    if (input.type !== "answer") throw new Error("The session has moved on to something else.");
    // The question closes with this answer, so what was typed in the lesson travels along.
    const { draft } = input, thinking = find("thinking"), answer = find("answer"), choice = doc.question.mode !== "text";
    const readingThinking = { text: input.channels.includes("readingThinking") ? draft.readingThinking : "", images: [] };
    const both = !choice && answer && !thinking && answer.part.title !== "Your answer";
    return { type: "answer", readingThinking,
      thinking: { text: join(draft.thinking, transcribed(thinking?.transcript), both ? UNCIRCLED : ""), images: thinking?.images ?? [] },
      answer: choice ? { dontKnow: doc.pick.dontKnow, values: doc.pick.dontKnow ? [] : doc.pick.values, images: [],
        ...(!doc.pick.dontKnow && doc.pick.other?.trim() ? { other: doc.pick.other.trim() } : {}), ...(doc.question.kind === "quiz" && confidence !== undefined ? { confidence } : {}) }
        : { ...(join(draft.text, transcribed(answer?.transcript)) ? { text: join(draft.text, transcribed(answer?.transcript)) } : {}), images: answer?.images ?? [] } };
  }
  const page = find("content"), circled = page?.images.length && page.part.pages.some(item => item.answer);
  const picked = followUp && hasPick(doc.pick) ? `My answer: ${pickText(doc)}` : "";
  return { type: route, content: { text: join(followUp ? `Here is my updated work on this earlier question: "${doc.question.text}"` : "", picked, circled ? CIRCLED : "", transcribed(page?.transcript)), images: page?.images ?? [] } };
}
/** Add an attached page to the submission of a plugin-owned question or problem editor. */
export function attach(input: PluginSubmission, sent: { images: readonly Picture[]; transcript?: string }, hasThinking: boolean): PluginSubmission {
  if (input.type === "plugin-problem-submission" || (input.type === "plugin-question-answer" && hasThinking))
    return { ...input, thinking: { text: join(input.thinking.text, transcribed(sent.transcript)), images: [...input.thinking.images, ...sent.images] } };
  if (input.type === "plugin-question-answer") return { ...input, answerImages: [...input.answerImages, ...sent.images] };
  return input;
}
