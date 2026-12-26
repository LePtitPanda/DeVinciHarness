import assert from "node:assert/strict";
import { it } from "node:test";
import { Book } from "../src/store.ts";
import { ellipse, type Stroke } from "../src/model.ts";
import { questionFor } from "../src/question.ts";
const stroke: Stroke = { tool: "pen", color: "ink", width: 3, points: [[0, 0, .5], [9, 0, .5]] };
function fixture() {
  const saves: any[] = []; let failing = false;
  const book = Book.create((async (_: string, value: unknown) => { if (failing) throw new Error("disk full"); saves.push(structuredClone(value)); }) as never, { sessionId: "s", session: "L", ...questionFor({ type: "text" } as never) });
  return { book, saves, fail(value: boolean) { failing = value; } };
}
it("an untouched page is never stored; ink is", async () => {
  const f = fixture(); f.book.setPaper("dots"); await f.book.flush(); assert.equal(f.saves.length, 0);
  f.book.edit({ strokes: [stroke] }); await f.book.flush(); assert.equal(f.saves.length, 1); assert.equal(f.saves[0].doc.pages[0].ink, true); await f.book.flush(); assert.equal(f.saves.length, 1);
});
it("the question on a page is kept with it, without ink, undo steps or a sent page counting as edited", async () => {
  const f = fixture(); f.book.update({ sent: "yes" }); f.book.setSticker({ x: 1, y: 2, w: 300 }); await f.book.flush();
  assert.deepEqual(f.saves[0].pages[0].sticker, [1, 2, 300]); assert.equal(f.book.doc.sent, "yes"); assert.equal(f.book.sheet.undo.length, 0);
  f.book.edit({ strokes: [stroke] }); f.book.step("undo"); assert.ok(f.book.sheet.page.sticker);
  const alone = fixture(); alone.book.setSticker({ x: 1, y: 2, w: 300 }); await alone.book.flush(); assert.equal(alone.saves.length, 1);
});
it("undo and redo restore ink and the answer loop", () => {
  const { book } = fixture(); book.edit({ strokes: [stroke] }); book.edit({ answer: ellipse(4, 0, 9, 9) }); book.step("undo"); assert.equal(book.sheet.page.answer, null); assert.equal(book.sheet.page.strokes.length, 1);
  book.step("undo"); assert.equal(book.sheet.page.strokes.length, 0); book.step("redo"); book.step("redo"); assert.ok(book.sheet.page.answer);
});
it("only one page holds the answer, and editing a sent page marks it", () => {
  const { book } = fixture(); book.edit({ strokes: [stroke], answer: ellipse(4, 0, 9, 9) }); book.addPage(); book.edit({ strokes: [stroke], answer: ellipse(4, 0, 9, 9) });
  assert.deepEqual(book.pages.map(page => !!page.answer), [false, true]); book.update({ sent: "yes" }); book.edit({ strokes: [] }); assert.equal(book.doc.sent, "edited");
});
it("a failed save is reported and retried with nothing lost", async () => {
  const f = fixture(); f.fail(true); f.book.edit({ strokes: [stroke] }); await f.book.flush(); assert.equal(f.book.saveError, "disk full");
  f.fail(false); await f.book.flush(); assert.equal(f.book.saveError, undefined); assert.equal(f.saves[0].pages.length, 1);
});
