import assert from "node:assert/strict";
import { it } from "node:test";
import { cleanShape, ellipse, encodePage, erases, EXPORT_LIMIT, exportTiles, mostlyInside, newId, parsePage, splitAnswer, type Page, type Point, type Stroke } from "../src/model.ts";
const stroke = (...points: Point[]): Stroke => ({ tool: "pen", color: "ink", width: 3, points });
const page = (strokes: Stroke[], answer: Page["answer"] = null): Page => ({ id: newId(), paper: "grid", strokes, answer });
const wobble = (points: (readonly [number, number])[]): Point[] => points.map(([x, y], i) => [x + Math.sin(i * 3), y + Math.cos(i * 5), .5]);

it("stored pages come back the same after rounding", () => {
  const value = page([stroke([1.23456, 2, .333], [5, 6, 1])], [[0, 0], [9, 9]]), back = parsePage(JSON.parse(JSON.stringify(encodePage(value))));
  assert.deepEqual(back.strokes[0]!.points, [[1.2, 2, .33], [5, 6, 1]]); assert.deepEqual(back.answer, value.answer);
  assert.throws(() => parsePage({ ...encodePage(value), strokes: [{ t: "pen", c: "url(x)", w: 3, p: [1, 2, 3] }] }));
});
it("held strokes become a line, circle or box, and scribbles stay", () => {
  assert.equal(cleanShape(wobble(Array.from({ length: 30 }, (_, i) => [i * 10, i * 2])))!.length, 2);
  const circle = cleanShape(wobble(Array.from({ length: 41 }, (_, i) => [100 + 60 * Math.cos(i / 20 * Math.PI), 100 + 58 * Math.sin(i / 20 * Math.PI)])))!;
  assert.ok(circle.every(p => Math.abs(Math.hypot(p[0] - 100, p[1] - 100) - 60) < 3));
  const side = Array.from({ length: 10 }, (_, i) => i * 10), box = cleanShape(wobble([...side.map(i => [i, 0] as const), ...side.map(i => [100, i] as const), ...side.map(i => [100 - i, 100] as const), ...side.map(i => [0, 100 - i] as const)]))!;
  assert.ok(box.some(p => Math.hypot(p[0], p[1]) < 4) && box.some(p => Math.hypot(p[0] - 100, p[1] - 100) < 4));
  assert.equal(cleanShape([[0, 0, .5], [3, 3, .5]]), null);
  assert.equal(cleanShape(Array.from({ length: 60 }, (_, i): Point => [i * 4, 40 * Math.sin(i), .5])), null);
});
it("a loop takes strokes that are mostly in it, by length", () => {
  const loop = ellipse(0, 0, 50, 50);
  assert.ok(mostlyInside(stroke([-40, 0, .5], [40, 0, .5]), loop)); assert.ok(!mostlyInside(stroke([0, 0, .5], [300, 0, .5]), loop)); assert.ok(mostlyInside(stroke([1, 1, .5]), loop));
});
it("the eraser catches strokes between two fast pointer positions", () => {
  const vertical = stroke([50, -50, .5], [50, 50, .5]);
  assert.ok(erases(vertical, [0, 0, .5], [100, 0, .5], 5)); assert.ok(!erases(vertical, [0, 90, .5], [100, 90, .5], 5));
});
it("circled ink is the answer and the rest is thinking", () => {
  const a = stroke([0, 0, .5], [10, 0, .5]), b = stroke([500, 0, .5], [510, 0, .5]), c = stroke([0, 0, .5]), split = splitAnswer([page([a, b], ellipse(505, 0, 40, 40)), page([c]), page([])]);
  assert.deepEqual(split.answer!.strokes, [b]); assert.deepEqual(split.rest.map(item => item.strokes), [[a], [c]]);
  assert.equal(splitAnswer([page([a], ellipse(900, 900, 5, 5))]).answer, null);
});
it("long pages are split, covering everything within the size limit", () => {
  assert.equal(exportTiles({ x: 0, y: 0, w: 400, h: 300 }).length, 1);
  const box = { x: -10, y: 30, w: 900, h: 5000 }, tiles = exportTiles(box);
  assert.ok(tiles.length > 1); assert.ok(tiles[0]!.y <= box.y); assert.ok(tiles.at(-1)!.y + tiles.at(-1)!.h >= box.y + box.h);
  tiles.forEach((tile, i) => { assert.ok(tile.h * tile.scale <= EXPORT_LIMIT + 1 && tile.w * tile.scale <= EXPORT_LIMIT + 1); if (i) assert.ok(tile.y < tiles[i - 1]!.y + tiles[i - 1]!.h); });
});
