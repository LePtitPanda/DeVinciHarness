import assert from "node:assert/strict";
import { it } from "node:test";
import { ellipse, newId, NO_PICK, type Doc, type Page, type Question } from "../src/model.ts";
import { questionFor, startingPick } from "../src/question.ts";
import { attach, blockedReason, CIRCLED, compose, partsFor, routeFor, UNCIRCLED, type Input, type Sent } from "../src/send.ts";
import { matches, when } from "../src/library.ts";

const occurrence = { messageId: "m", contentIndex: 0, toolCallId: "t", toolName: "quiz" };
const ink = (x: number) => ({ tool: "pen" as const, color: "ink" as const, width: 3, points: [[x, 0, .5], [x + 9, 0, .5]] as const });
const page = (answer: Page["answer"] = null): Page => ({ id: newId(), paper: "grid", strokes: [ink(0), ink(500)], answer });
const question = (change: Partial<Question> = {}): Question => ({ type: "answer", occurrence, label: "Check", text: "Q?", context: "", mode: "text", kind: "explain", options: [], ...change });
const doc = (change: Partial<Doc> = {}): Doc => ({ id: newId(), sessionId: "s", session: "L", question: question(), revealed: true, pick: NO_PICK, sent: "no", createdAt: 0, updatedAt: 0, pages: [], ...change });
const answerInput = (change = {}, draft = {}) => ({ type: "answer", channels: ["answer", "thinking"], revealed: true, question: { occurrence, question: "Q?", mode: "text", kind: "explain", options: [], ...change },
  draft: { dontKnow: false, values: [], otherSelected: false, other: "", text: "", thinking: "", readingThinking: "", ...draft } }) as unknown as Input;
const image = { type: "image" as const, mimeType: "image/png" as const, data: "AAAA" };
const withImages = (parts: ReturnType<typeof partsFor>): Sent[] => parts.map(part => ({ part, images: [{ ...image, data: part.id }] }));

it("a circled page is sent once as thinking and once as answer", () => {
  const parts = partsFor(doc(), [page(ellipse(505, 0, 40, 40))], "answer"), out = compose(doc(), "answer", false, withImages(parts), answerInput({}, { thinking: "typed" }));
  assert.ok(out.type === "answer"); assert.deepEqual([out.thinking.images[0]!.data, out.answer.images[0]!.data, out.thinking.text], ["thinking", "answer", "typed"]);
});
it("an uncircled page is the answer picture, with a note that it also holds the thinking", () => {
  const out = compose(doc(), "answer", false, withImages(partsFor(doc(), [page()], "answer")), answerInput());
  assert.ok(out.type === "answer"); assert.equal(out.answer.images.length, 1); assert.equal(out.thinking.images.length, 0); assert.equal(out.thinking.text, UNCIRCLED);
});
it("multiple choice sends the tapped option, confidence and all ink as thinking", () => {
  const item = doc({ question: question({ mode: "single-select", kind: "quiz", options: [{ label: "Two", value: "b" }] }), pick: { values: ["b"], dontKnow: false, other: null } });
  const parts = partsFor(item, [page()], "answer"), out = compose(item, "answer", false, withImages(parts), answerInput({ mode: "single-select", kind: "quiz" }), 70);
  assert.ok(out.type === "answer"); assert.deepEqual(out.answer, { dontKnow: false, values: ["b"], images: [], confidence: 70 }); assert.equal(out.thinking.images[0]!.data, "thinking");
  assert.match(blockedReason({ ...item, pick: NO_PICK }, parts, "answer")!, /Choose an option/); assert.equal(blockedReason(item, [], "answer"), undefined);
});
it("a checked transcription replaces the picture", () => {
  const parts = partsFor(doc(), [page()], "answer"), out = compose(doc(), "answer", false, parts.map(part => ({ part, images: [], transcript: "x=[unclear]" })), answerInput());
  assert.ok(out.type === "answer"); assert.equal(out.answer.images.length, 0); assert.match(out.answer.text!, /Transcribed from my handwriting\]\nx=\[unclear\]/);
});
it("a page of an answered question goes out as a message, and waits while another question is open", () => {
  const text = { type: "text" } as unknown as Input, route = routeFor(doc({ sent: "edited" }), text); assert.deepEqual(route, { route: "text", followUp: true });
  const out = compose(doc(), "text", true, withImages(partsFor(doc(), [page(ellipse(505, 0, 40, 40))], "text")), text);
  assert.ok(out.type === "text"); assert.match(out.content.text, /earlier question: "Q\?"/); assert.ok(out.content.text.includes(CIRCLED));
  assert.ok("blocked" in routeFor(doc(), answerInput({ occurrence: { ...occurrence, toolCallId: "other" } })));
  assert.deepEqual(routeFor(doc(), answerInput()), { route: "answer", followUp: false });
});
it("plugin-owned editors keep their own answer", () => {
  const input = { type: "plugin-problem-submission", submission: { code: "1" }, submissionImages: [], thinking: { text: "a", images: [] } } as never, out = attach(input, { images: [image] }, true);
  assert.ok(out.type === "plugin-problem-submission"); assert.deepEqual([out.submission, out.thinking.images.length, out.submissionImages.length], [{ code: "1" }, 1, 0]);
});
it("the question keeps display order and drops anything private", () => {
  const input = answerInput({ mode: "multi-select", kind: "ask", options: [{ label: "B", value: "b", description: "why", correct: true }, { label: "A", value: "a" }] }, { values: ["a"], otherSelected: true, other: "mine" });
  assert.deepEqual(questionFor(input).question.options, [{ label: "B", value: "b", description: "why" }, { label: "A", value: "a" }]);
  assert.deepEqual(startingPick(input), { values: ["a"], dontKnow: false, other: "mine" });
});
it("Pages search covers questions and lessons; edited pages count as not sent", () => {
  const item = { doc: doc({ sent: "edited", session: "Algebra" }), lesson: true };
  assert.ok(matches(item, "alg", "unsent")); assert.ok(!matches(item, "", "sent")); assert.ok(!matches(item, "zzz", "all")); assert.equal(when(0, 59 * 60000), "59 min ago");
});
it("the question placed on a page is never sent, and does not make an empty page sendable", () => {
  const sticker = { x: 0, y: 0, w: 300 }; assert.deepEqual(partsFor(doc(), [{ ...page(), strokes: [], sticker }], "answer"), []);
  const plain = page(); assert.deepEqual(partsFor(doc(), [{ ...plain, sticker }], "answer").map(part => part.pages.map(item => item.strokes)), partsFor(doc(), [plain], "answer").map(part => part.pages.map(item => item.strokes)));
});
