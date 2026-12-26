/** Page data and pure geometry, shared by the window and the backend. */
export type Point = readonly [x: number, y: number, pressure: number];
export type Spot = readonly [x: number, y: number];
export const COLORS = ["ink", "red", "blue", "green", "gold", "hl"] as const;
export type Color = (typeof COLORS)[number];
export const PAPERS = ["blank", "lined", "grid", "dots"] as const;
export type Paper = (typeof PAPERS)[number];
export interface Stroke { readonly tool: "pen" | "hl"; readonly color: Color; readonly width: number; readonly points: readonly Point[] }
/** One sheet. `answer` is the loop the learner drew around their final answer. */
/** Where the question sits on a page, for the learner only: it is never part of what is sent. */
export interface Sticker { readonly x: number; readonly y: number; readonly w: number }
export interface Page { readonly id: string; readonly paper: Paper; readonly strokes: readonly Stroke[]; readonly answer: readonly Spot[] | null; readonly sticker?: Sticker }
export interface Occurrence { readonly messageId: string; readonly contentIndex: number; readonly toolCallId: string; readonly toolName: string }
export type InputType = "text" | "answer" | "thinking" | "plugin-question-answer" | "plugin-problem-submission";
export interface Question {
  readonly type: InputType;
  /** Absent for free pages, which answer nothing in particular. */
  readonly occurrence: Occurrence | null;
  readonly label: string;
  readonly text: string;
  readonly context: string;
  readonly mode: "text" | "single-select" | "multi-select";
  readonly options: readonly { readonly label: string; readonly value: string; readonly description?: string }[];
  /** quiz: "I don't know" and confidence; ask: "Other". */
  readonly kind: "quiz" | "ask" | "explain" | "none";
}
export interface Pick { readonly values: readonly string[]; readonly dontKnow: boolean; readonly other: string | null }
export const SENT = ["no", "yes", "edited"] as const;
export interface Doc {
  readonly id: string;
  readonly sessionId: string;
  readonly session: string;
  readonly question: Question;
  readonly revealed: boolean;
  readonly pick: Pick;
  readonly sent: (typeof SENT)[number];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly pages: readonly { readonly id: string; readonly paper: Paper; readonly ink: boolean }[];
}
export interface Tools {
  readonly pens: readonly { readonly color: Color; readonly width: number }[];
  readonly highlighter: { readonly color: Color; readonly width: number };
  /** Diameter of the eraser on screen. */
  readonly eraser: number;
  /** Whether a finger draws. A detected pen turns this off once. */
  readonly finger: boolean;
  readonly penSeen: boolean;
}
export const DEFAULT_TOOLS: Tools = { pens: [{ color: "ink", width: 3 }, { color: "red", width: 3 }, { color: "blue", width: 5 }],
  highlighter: { color: "hl", width: 24 }, eraser: 28, finger: true, penSeen: false };
export const NO_PICK: Pick = { values: [], dontKnow: false, other: null };
export const hasPick = (pick: Pick) => pick.values.length > 0 || pick.dontKnow || !!pick.other?.trim();
export const occurrenceKey = (value: Occurrence) => JSON.stringify([value.messageId, value.contentIndex, value.toolCallId, value.toolName]);

/* ── storage form: points become one flat rounded list ── */
const fail = (what: string): never => { throw new Error(`Invalid drawing data: ${what}.`); };
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail(what);
const text = (value: unknown, what: string): string => typeof value === "string" ? value : fail(what);
const finite = (value: unknown, what: string): number => typeof value === "number" && Number.isFinite(value) ? value : fail(what);
const one = <T extends string>(value: unknown, list: readonly T[], what: string): T => list.includes(value as T) ? value as T : fail(what);
const list = (value: unknown, what: string): unknown[] => Array.isArray(value) ? value : fail(what);
export const validId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9]{8,40}$/.test(value);
const id = (value: unknown): string => validId(value) ? value : fail("id");
const round = (value: number, by: number) => Math.round(value * by) / by;

export function encodePage(page: Page) {
  return { id: page.id, paper: page.paper, answer: page.answer && page.answer.flatMap(([x, y]) => [round(x, 10), round(y, 10)]),
    ...(page.sticker ? { sticker: [page.sticker.x, page.sticker.y, page.sticker.w].map(n => round(n, 10)) } : {}),
    strokes: page.strokes.map(s => ({ t: s.tool, c: s.color, w: s.width, p: s.points.flatMap(([x, y, z]) => [round(x, 10), round(y, 10), round(z, 100)]) })) };
}
function groups(value: unknown, size: number, what: string): number[][] {
  const flat = list(value, what), result: number[][] = [];
  if (!flat.length || flat.length % size) fail(what);
  for (let i = 0; i < flat.length; i += size) result.push(flat.slice(i, i + size).map(n => finite(n, what)));
  return result;
}
export function parsePage(value: unknown): Page {
  const input = record(value, "page"), sticker = input.sticker === undefined ? undefined : groups(input.sticker, 3, "sticker")[0]!;
  if (sticker && (sticker[2]! < 40 || sticker[2]! > 10000)) fail("sticker");
  return { ...(sticker ? { sticker: { x: sticker[0]!, y: sticker[1]!, w: sticker[2]! } } : {}), id: id(input.id), paper: one(input.paper, PAPERS, "paper"),
    answer: input.answer === null ? null : groups(input.answer, 2, "answer") as unknown as Spot[],
    strokes: list(input.strokes, "strokes").map(value => {
      const stroke = record(value, "stroke"), width = finite(stroke.w, "width");
      if (width <= 0 || width > 200) fail("width");
      return { tool: one(stroke.t, ["pen", "hl"] as const, "tool"), color: one(stroke.c, COLORS, "color"), width, points: groups(stroke.p, 3, "points") as unknown as Point[] };
    }) };
}
export function parseDoc(value: unknown): Doc {
  const input = record(value, "document"), q = record(input.question, "question"), pick = record(input.pick, "pick");
  const o = q.occurrence === null ? null : record(q.occurrence, "occurrence");
  const pages = list(input.pages, "pages").map(value => {
    const page = record(value, "page");
    return { id: id(page.id), paper: one(page.paper, PAPERS, "paper"), ink: page.ink === true };
  });
  if (!pages.length || new Set(pages.map(page => page.id)).size !== pages.length) fail("pages");
  const sessionId = text(input.sessionId, "session");
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) fail("session");
  return { id: id(input.id), sessionId, session: text(input.session, "session title"), revealed: input.revealed === true,
    question: { type: one(q.type, ["text", "answer", "thinking", "plugin-question-answer", "plugin-problem-submission"] as const, "question type"),
      occurrence: o && { messageId: text(o.messageId, "occurrence"), contentIndex: finite(o.contentIndex, "occurrence"), toolCallId: text(o.toolCallId, "occurrence"), toolName: text(o.toolName, "occurrence") },
      label: text(q.label, "label"), text: text(q.text, "question text"), context: text(q.context, "context"), mode: one(q.mode, ["text", "single-select", "multi-select"] as const, "mode"),
      kind: one(q.kind, ["quiz", "ask", "explain", "none"] as const, "kind"),
      options: list(q.options, "options").map(value => {
        const option = record(value, "option");
        return { label: text(option.label, "option"), value: text(option.value, "option"), ...(typeof option.description === "string" ? { description: option.description } : {}) };
      }) },
    pick: { values: list(pick.values, "pick").map(value => text(value, "pick")), dontKnow: pick.dontKnow === true, other: pick.other === null ? null : text(pick.other, "pick") },
    sent: one(input.sent, SENT, "sent"), createdAt: finite(input.createdAt, "date"), updatedAt: finite(input.updatedAt, "date"), pages };
}
export function parseTools(value: unknown): Tools {
  const input = record(value, "tools");
  const size = (value: unknown) => { const width = finite(value, "width"); return width > 0 && width <= 200 ? width : fail("width"); };
  const tool = (value: unknown) => {
    const item = record(value, "tool");
    return { color: one(item.color, COLORS, "color"), width: size(item.width) };
  };
  const pens = list(input.pens, "pens").map(tool);
  if (pens.length !== 3) fail("pens");
  return { pens, highlighter: tool(input.highlighter), eraser: size(input.eraser ?? DEFAULT_TOOLS.eraser), finger: input.finger === true, penSeen: input.penSeen === true };
}
export function newId(): string { return crypto.randomUUID().replaceAll("-", ""); }

/* ── geometry ── */
export interface Box { x: number; y: number; w: number; h: number }
/** Painted width of a pen segment; pressure runs from 0 to 1. */
export const penWidth = (width: number, a: Point, b: Point) => width * (.45 + 1.1 * (a[2] + b[2]) / 2);
const reach = (stroke: Stroke) => stroke.tool === "pen" ? stroke.width * .8 : stroke.width / 2;
const cached = new WeakMap<Stroke, Box>();
export function strokeBox(stroke: Stroke): Box {
  let box = cached.get(stroke);
  if (!box) {
    const r = reach(stroke), around = spotsBox(stroke.points);
    cached.set(stroke, box = { x: around.x - r, y: around.y - r, w: around.w + 2 * r, h: around.h + 2 * r });
  }
  return box;
}
function spotsBox(spots: readonly (Spot | Point)[]): Box {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const p of spots) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
  return { x: a, y: b, w: c - a, h: d - b };
}
export function unionBox(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}
export const pageBox = (page: { readonly strokes: readonly Stroke[]; readonly answer: Page["answer"] }) => unionBox([...page.strokes.map(strokeBox), ...(page.answer ? [spotsBox(page.answer)] : [])]);

export function inside(p: Spot | Point, loop: readonly (Spot | Point)[]): boolean {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!, b = loop[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
/** More than half of a stroke lies in the loop. Long straight segments count by length. */
export function mostlyInside(stroke: Stroke, loop: readonly (Spot | Point)[]): boolean {
  let total = 0, within = 0;
  const p = stroke.points;
  if (p.length === 1) return inside(p[0]!, loop);
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!, b = p[i]!, length = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.min(200, Math.ceil(length / 6)));
    for (let k = 0; k < steps; k++) {
      const t = (k + .5) / steps;
      total += length / steps;
      if (inside([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], loop)) within += length / steps;
    }
  }
  return total ? within > total / 2 : inside(p[0]!, loop);
}
export function distance(p: Spot | Point, a: Spot | Point, b: Spot | Point): number {
  const u = b[0] - a[0], v = b[1] - a[1], l = u * u + v * v;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * u + (p[1] - a[1]) * v) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * u, p[1] - a[1] - t * v);
}
/** The part of segment a–b, from 0 to 1, that a circle moving from `from` to `to` covers. */
function covered(a: Point, b: Point, from: Point, to: Point, r: number): [number, number] | null {
  const dx = b[0] - a[0], dy = b[1] - a[1], ux = to[0] - from[0], uy = to[1] - from[1], length = Math.hypot(ux, uy);
  let start = Infinity, end = -Infinity;
  const add = (s: number, e: number) => { s = Math.max(0, s); e = Math.min(1, e); if (s <= e) { start = Math.min(start, s); end = Math.max(end, e); } };
  // The swept area is a circle at each end and a band between them. It is convex, so one stretch covers all three.
  for (const c of [from, to]) {
    const x = a[0] - c[0], y = a[1] - c[1], A = dx * dx + dy * dy, B = x * dx + y * dy, C = x * x + y * y - r * r, D = B * B - A * C;
    if (!A) { if (C < 0) add(0, 1); } else if (D > 0) add((-B - Math.sqrt(D)) / A, (-B + Math.sqrt(D)) / A);
  }
  if (length) {
    const x = a[0] - from[0], y = a[1] - from[1];
    let s = 0, e = 1;
    for (const [at, step, low, high] of [[(x * ux + y * uy) / length, (dx * ux + dy * uy) / length, 0, length], [(y * ux - x * uy) / length, (dy * ux - dx * uy) / length, -r, r]] as const) {
      if (!step) { if (at <= low || at >= high) e = -1; continue; }
      const p = (low - at) / step, q = (high - at) / step;
      s = Math.max(s, Math.min(p, q)); e = Math.min(e, Math.max(p, q));
    }
    add(s, e);
  }
  return start < end ? [start, end] : null;
}
/** What an eraser moving from `from` to `to` leaves of a stroke: the same stroke when it misses, otherwise the pieces around it. */
export function cut(stroke: Stroke, from: Point, to: Point, radius: number): Stroke[] {
  const box = strokeBox(stroke), r = radius + stroke.width / 2, p = stroke.points;
  if (Math.max(from[0], to[0]) < box.x - radius || Math.min(from[0], to[0]) > box.x + box.w + radius ||
    Math.max(from[1], to[1]) < box.y - radius || Math.min(from[1], to[1]) > box.y + box.h + radius) return [stroke];
  if (p.length === 1) return distance(p[0]!, from, to) < r ? [] : [stroke];
  const pieces: Point[][] = [];
  let piece: Point[] = [], touched = false;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!, b = p[i]!, hit = covered(a, b, from, to, r);
    const at = (t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    if (!hit) { if (!piece.length) piece.push(a); piece.push(b); continue; }
    touched = true;
    if (hit[0] > 0) { if (!piece.length) piece.push(a); piece.push(at(hit[0])); }
    if (piece.length) pieces.push(piece);
    piece = hit[1] < 1 ? [at(hit[1]), b] : [];
  }
  if (!touched) return [stroke];
  if (piece.length) pieces.push(piece);
  // Crumbs under a pixel would stay behind as dots.
  return pieces.filter(points => { const { w, h } = spotsBox(points); return w + h >= 1; }).map(points => ({ ...stroke, points }));
}
/** Turn a held freehand stroke into a clean line, circle/ellipse or box, or nothing. */
export function cleanShape(points: readonly Point[]): Point[] | null {
  const a = points[0]!, b = points.at(-1)!;
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  if (length < 30) return null;
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > length * .22)
    return Math.max(...points.map(p => distance(p, a, b))) < length * .14 ? [[a[0], a[1], .5], [b[0], b[1], .5]] : null;
  const box = spotsBox(points), cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  if (!box.w || !box.h) return null;
  let round = 0, square = 0;
  for (const p of points) {
    const u = (p[0] - cx) / (box.w / 2), v = (p[1] - cy) / (box.h / 2);
    round += Math.abs(Math.hypot(u, v) - 1); square += Math.abs(Math.max(Math.abs(u), Math.abs(v)) - 1);
  }
  // Neither a circle nor a box: leave the scribble as it was drawn.
  if (Math.min(round, square) > points.length * .18 || Math.hypot(a[0] - b[0], a[1] - b[1]) > Math.hypot(box.w, box.h) * .4) return null;
  let rx = box.w / 2, ry = box.h / 2;
  if (Math.abs(rx - ry) < .18 * Math.max(rx, ry)) rx = ry = (rx + ry) / 2;
  if (round <= square) return ellipse(cx, cy, rx, ry).map(p => [p[0], p[1], .5]);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]] as const, result: Point[] = [];
  for (let i = 0; i < 4; i++) for (let t = 0; t < 8; t++)
    result.push([cx + rx * (corners[i]![0] + (corners[i + 1]![0] - corners[i]![0]) * t / 8), cy + ry * (corners[i]![1] + (corners[i + 1]![1] - corners[i]![1]) * t / 8), .5]);
  return [...result, [cx - rx, cy - ry, .5]];
}
export const ellipse = (x: number, y: number, rx: number, ry: number): Spot[] =>
  Array.from({ length: 65 }, (_, i) => [x + rx * Math.cos(i / 32 * Math.PI), y + ry * Math.sin(i / 32 * Math.PI)]);
export function axes(x: number, y: number, w: number, h: number): Stroke[] {
  const line = (a: number, b: number, c: number, d: number): Stroke => ({ tool: "pen", color: "ink", width: 2.5, points: [[a, b, .5], [c, d, .5]] }), v = x + w * .2;
  return [line(x, y, x + w, y), line(x + w - 9, y - 6, x + w, y), line(x + w - 9, y + 6, x + w, y),
    line(v, y + h * .35, v, y - h), line(v - 6, y - h + 9, v, y - h), line(v + 6, y - h + 9, v, y - h)];
}

/** Split the pages into what was circled and everything else. */
export function splitAnswer(pages: readonly Page[]): { answer: Page | null; rest: Page[] } {
  let answer: Page | null = null;
  const rest = pages.map(page => {
    if (!page.answer) return page;
    const circled = page.strokes.filter(stroke => mostlyInside(stroke, page.answer!));
    if (!circled.length) return page;
    answer = { ...page, strokes: circled, answer: null };
    return { ...page, strokes: page.strokes.filter(stroke => !circled.includes(stroke)), answer: null };
  });
  return { answer, rest: rest.filter(page => page.strokes.length) };
}
/** Long pages become several pictures, so writing stays readable for the model. */
export const EXPORT_LIMIT = 1960;
export function exportTiles(box: Box): { x: number; y: number; w: number; h: number; scale: number }[] {
  const x = box.x - 24, y = box.y - 24, w = box.w + 48, h = box.h + 48;
  const scale = Math.min(2, EXPORT_LIMIT / w), tall = EXPORT_LIMIT / scale;
  if (h <= tall) return [{ x, y, w, h, scale }];
  const overlap = Math.min(80, tall / 4), count = Math.ceil((h - overlap) / (tall - overlap)), step = (h - tall) / (count - 1);
  return Array.from({ length: count }, (_, i) => ({ x, y: y + i * step, w, h: tall, scale }));
}
