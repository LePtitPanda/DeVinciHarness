import assert from "node:assert/strict";
import { it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { DEFAULT_TOOLS, newId, NO_PICK, type Doc, type Page } from "../src/model.ts";
import { lessonText } from "../src/transcribe.ts";

const occurrence = { messageId: "m1", contentIndex: 0, toolCallId: "t1", toolName: "quiz" };
function sample(change: Partial<Doc> = {}, page: Partial<Page> = {}) {
  const sheet: Page = { id: newId(), paper: "grid", strokes: [{ tool: "pen", color: "ink", width: 3, points: [[1, 2, .5], [3, 4, .5]] }], answer: null, ...page };
  const doc: Doc = { id: newId(), sessionId: "s1", session: "Lesson", revealed: true, pick: NO_PICK, sent: "no", createdAt: 1, updatedAt: 1, pages: [{ id: sheet.id, paper: sheet.paper, ink: true }],
    question: { type: "answer", occurrence, label: "Check", text: "2+2?", context: "", mode: "text", options: [], kind: "explain" }, ...change };
  const wire = { id: sheet.id, paper: sheet.paper, answer: null, strokes: sheet.strokes.map(s => ({ t: s.tool, c: s.color, w: s.width, p: s.points.flat() })) };
  return { doc, wire };
}
function fixture(catalog: unknown = {}, complete: (request: any) => unknown = () => { throw new Error("no model"); }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "drawing-pad-test-")), handlers = new Map<string, (input: unknown) => any>();
  const messages = [{ role: "assistant", content: [{ type: "text", text: "Let us add." }, { type: "toolCall", name: "quiz", arguments: { correctAnswer: "SECRET" } }] }];
  activate({ dataDirectory: path.join(root, "data"), signal: new AbortController().signal, handle(name: string, fn: (input: unknown) => unknown) { handlers.set(name, fn); return () => {}; },
    learning: { listSessions: () => [{ id: "s1", title: "Renamed lesson" }], getSession: () => ({ messages }) },
    inference: { catalog: async () => catalog, complete: async (request: unknown) => complete(request) } } as unknown as PluginBackendContext);
  return { root, call: (name: string, input?: unknown) => handlers.get(name)!(input), close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
it("saves pages, finds them by question and lists them with the current lesson title", () => {
  const f = fixture(); try {
    const { doc, wire } = sample(), gone = sample({ sessionId: "deleted", updatedAt: 5 });
    f.call("save", { doc, pages: [wire] }); f.call("save", { doc: gone.doc, pages: [gone.wire] });
    assert.deepEqual(f.call("find", { sessionId: "s1", occurrence }).pages, [wire]);
    assert.equal(f.call("find", { sessionId: "s1", occurrence: { ...occurrence, toolCallId: "t2" } }), null);
    assert.equal(f.call("find", { sessionId: "s1", occurrence: null }), null);
    assert.deepEqual(f.call("list").map((item: any) => [item.doc.session, item.lesson]), [["Lesson", false], ["Renamed lesson", true]]);
    assert.equal(fs.readdirSync(path.join(f.root, "data/pages", doc.id)).filter(name => name.endsWith(".tmp")).length, 0);
  } finally { f.close(); }
});
it("a free page is reused only until it is sent", () => {
  const f = fixture(); try {
    const { doc, wire } = sample(); const free = { ...doc, question: { ...doc.question, type: "text" as const, occurrence: null } };
    f.call("save", { doc: free, pages: [wire] }); assert.equal(f.call("find", { sessionId: "s1", occurrence: null }).doc.id, doc.id);
    f.call("save", { doc: { ...free, sent: "yes" }, pages: [] }); assert.equal(f.call("find", { sessionId: "s1", occurrence: null }), null);
  } finally { f.close(); }
});
it("rejects unsafe ids, foreign pages and malformed ink; one damaged document does not hide the rest", () => {
  const f = fixture(); try {
    const { doc, wire } = sample(), log = console.error; console.error = () => {};
    try {
      assert.throws(() => f.call("save", { doc: { ...doc, id: "../../escape" }, pages: [] })); assert.throws(() => f.call("get", { id: "../x" }));
      assert.throws(() => f.call("save", { doc, pages: [{ ...wire, id: newId() }] }), /does not belong/);
      assert.throws(() => f.call("save", { doc, pages: [{ ...wire, strokes: [{ t: "pen", c: "ink", w: 3, p: [1, 2] }] }] }));
      f.call("save", { doc, pages: [wire] }); const bad = sample(); f.call("save", { doc: bad.doc, pages: [bad.wire] });
      fs.writeFileSync(path.join(f.root, "data/pages", bad.doc.id, "doc.json"), "{"); assert.equal(f.call("list").length, 1);
    } finally { console.error = log; }
  } finally { f.close(); }
});
it("remembers the three pens", () => {
  const f = fixture(); try { assert.equal(f.call("get-tools"), null); f.call("set-tools", DEFAULT_TOOLS); assert.deepEqual(f.call("get-tools"), DEFAULT_TOOLS); assert.throws(() => f.call("set-tools", { ...DEFAULT_TOOLS, pens: [] })); } finally { f.close(); }
});
it("transcription carries the question, options and lesson but never a tool call's answer key", async () => {
  let request: any; const model = { provider: "p", id: "v" }, image = { type: "image", mimeType: "image/png", data: "AAAA" };
  const f = fixture({ slots: { vision: { model } }, models: [{ ...model, input: ["text", "image"] }] }, value => { request = value; return { content: [{ type: "text", text: " x=2 " }], stopReason: "stop" }; });
  try {
    assert.equal(await f.call("transcribe", { sessionId: "s1", session: "Sums", question: "2+2?", options: ["Three", "Four"], images: [image] }), "x=2");
    const sent = JSON.stringify(request); for (const text of ["2+2?", "- Four", "Let us add.", "[unclear]"]) assert.ok(sent.includes(text), text);
    assert.ok(!sent.includes("SECRET")); assert.ok(!lessonText([{ role: "toolResult", content: "SECRET" }]).includes("SECRET"));
  } finally { f.close(); }
  const none = fixture({ slots: { vision: null }, models: [] }); try { await assert.rejects(none.call("transcribe", { sessionId: "s1", images: [image] }), /No model is set/); } finally { none.close(); }
});
