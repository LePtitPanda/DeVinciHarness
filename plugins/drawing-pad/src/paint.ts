import { exportTiles, pageBox, penWidth, strokeBox, type Box, type Color, type Page, type Paper, type Spot, type Stroke } from "./model.ts";

export type Palette = Record<Color | "bg" | "rule" | "dim" | "card", string>;
/** Pictures for the AI are always dark ink on white, whatever the app theme. */
export const PRINT: Palette = { ink: "#1b1b1b", red: "#d02f2f", blue: "#1f62d0", green: "#1b8244", gold: "#a87500", hl: "#ffd93b", bg: "#ffffff", rule: "#ffffff", dim: "#666666", card: "#ffffff" };
const VARS: Record<keyof Palette, string> = { ink: "--dp-ink", red: "--dp-red", blue: "--dp-blue", green: "--dp-green", gold: "--dp-gold", hl: "--dp-hl", bg: "--background", rule: "--dp-rule", dim: "--muted-foreground", card: "--card" };
export const colorVar = (color: Color) => `var(${VARS[color]})`;
/** Resolve the app theme as the pad's own element sees it. */
export function readPalette(root: HTMLElement): Palette {
  const probe = document.createElement("i"); probe.hidden = true; root.append(probe);
  try {
    return Object.fromEntries(Object.entries(VARS).map(([name, variable]) => {
      probe.style.color = `var(${variable})`; return [name, getComputedStyle(probe).color];
    })) as Palette;
  } finally { probe.remove(); }
}
export function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Drawing is unavailable in this browser.");
  return g;
}
export function trace(g: CanvasRenderingContext2D, spots: readonly (readonly number[])[]): void {
  g.beginPath(); spots.forEach((p, i) => i ? g.lineTo(p[0]!, p[1]!) : g.moveTo(p[0]!, p[1]!));
}
export function paintStroke(g: CanvasRenderingContext2D, stroke: Stroke, palette: Palette): void {
  g.lineCap = g.lineJoin = "round"; g.strokeStyle = g.fillStyle = palette[stroke.color];
  const p = stroke.points;
  if (stroke.tool === "hl") {
    g.globalAlpha = .5; g.lineWidth = stroke.width; trace(g, p.length === 1 ? [p[0]!, p[0]!] : p); g.stroke(); g.globalAlpha = 1; return;
  }
  if (p.length === 1) { g.beginPath(); g.arc(p[0]![0], p[0]![1], penWidth(stroke.width, p[0]!, p[0]!) / 2, 0, 7); g.fill(); return; }
  // Smooth through segment midpoints, with each piece as wide as its pressure.
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!, b = p[i]!, before = p[i - 2] ?? a, last = i === p.length - 1;
    g.lineWidth = penWidth(stroke.width, a, b); g.beginPath();
    if (i === 1) g.moveTo(a[0], a[1]); else g.moveTo((before[0] + a[0]) / 2, (before[1] + a[1]) / 2);
    g.quadraticCurveTo(a[0], a[1], last ? b[0] : (a[0] + b[0]) / 2, last ? b[1] : (a[1] + b[1]) / 2); g.stroke();
  }
}
/** The strokes to paint over what is already there, or null when the page must be painted again. */
export function strokesAdded(old: Page, page: Page): readonly Stroke[] | null {
  if (old.paper !== page.paper || old.answer !== page.answer || page.strokes.length < old.strokes.length || old.strokes.some((s, i) => s !== page.strokes[i])) return null;
  const added = page.strokes.slice(old.strokes.length);
  // Highlighter goes under ink, and ink under the answer loop.
  return added.length && (page.answer || added.some(s => s.tool === "hl")) ? null : added;
}
/** Highlighter always lies under the ink. `view` skips strokes outside it. */
export function paintStrokes(g: CanvasRenderingContext2D, strokes: readonly Stroke[], palette: Palette, view?: Box): void {
  for (const tool of ["hl", "pen"] as const) for (const stroke of strokes) {
    if (stroke.tool !== tool) continue;
    if (view) { const b = strokeBox(stroke); if (b.x > view.x + view.w || b.x + b.w < view.x || b.y > view.y + view.h || b.y + b.h < view.y) continue; }
    paintStroke(g, stroke, palette);
  }
}
export function paintAnswer(g: CanvasRenderingContext2D, loop: readonly Spot[], zoom: number, palette: Palette): void {
  trace(g, loop); g.closePath(); g.strokeStyle = g.fillStyle = palette.gold; g.lineWidth = 2.2 / zoom;
  g.setLineDash([9 / zoom, 6 / zoom]); g.stroke(); g.setLineDash([]);
  g.globalAlpha = .08; g.fill(); g.globalAlpha = 1;
  const right = loop.reduce((most, p) => p[0] > most[0] ? p : most);
  g.font = `600 ${14 / zoom}px ui-sans-serif, system-ui, sans-serif`; g.textAlign = "left";
  g.fillText("Answer", right[0] + 9 / zoom, right[1] + 5 / zoom);
}
export function paintPaper(g: CanvasRenderingContext2D, paper: Paper, view: { x: number; y: number; z: number }, w: number, h: number, palette: Palette): void {
  if (paper === "blank") return;
  const step = 36 * view.z * (view.z < .5 ? 2 : 1), ox = ((view.x % step) + step) % step, oy = ((view.y % step) + step) % step;
  if (paper === "dots") {
    g.fillStyle = palette.dim; g.globalAlpha = .45;
    for (let x = ox; x < w; x += step) for (let y = oy; y < h; y += step) g.fillRect(x - 1, y - 1, 2, 2);
    g.globalAlpha = 1; return;
  }
  g.strokeStyle = palette.rule; g.lineWidth = 1; g.beginPath();
  for (let y = oy; y < h; y += step) { g.moveTo(0, y); g.lineTo(w, y); }
  if (paper === "grid") for (let x = ox; x < w; x += step) { g.moveTo(x, 0); g.lineTo(x, h); }
  g.stroke();
}
/** Fit a page's ink into a preview canvas. */
export function paintPreview(canvas: HTMLCanvasElement, page: Page | undefined, palette: Palette, paper: boolean): void {
  const w = canvas.clientWidth || 300, h = canvas.clientHeight || 170;
  canvas.width = w * 2; canvas.height = h * 2;
  const g = context(canvas); g.scale(2, 2); g.fillStyle = palette.bg; g.fillRect(0, 0, w, h);
  if (page && paper) paintPaper(g, page.paper, { x: 0, y: 0, z: .5 }, w, h, palette);
  const box = page && pageBox(page);
  if (!page || !box) { g.fillStyle = palette.dim; g.font = "14px ui-sans-serif, system-ui, sans-serif"; g.textAlign = "center"; g.fillText("Empty", w / 2, h / 2); return; }
  const room = page.answer ? 100 : 32, z = Math.min(1.1, (w - room) / Math.max(1, box.w), (h - 28) / Math.max(1, box.h));
  g.translate(w / 2 - (box.x + box.w / 2) * z - (page.answer ? 26 : 0), h / 2 - (box.y + box.h / 2) * z); g.scale(z, z);
  paintStrokes(g, page.strokes, palette); if (page.answer) paintAnswer(g, page.answer, z, palette);
}
export type Picture = { type: "image"; mimeType: "image/png"; data: string };
/** Export a page's ink. A visible loop is drawn when the page still carries one. */
/** The caption is part of the picture: some providers separate pictures from the
 * text that labels them, and thinking must never be read as the answer. */
export function pictures(page: Page, caption = ""): Picture[] {
  const box = pageBox(page);
  if (!page.strokes.length || !box) return [];
  if (page.answer) box.w += 70; // Room for the loop's label.
  const band = caption ? 36 : 0;
  return exportTiles(box).map(tile => {
    const canvas = document.createElement("canvas"), width = Math.round(tile.w * tile.scale), height = Math.max(1, Math.round(tile.h * tile.scale));
    canvas.width = Math.max(1, width, caption ? 340 : 0); canvas.height = height + band;
    const g = context(canvas); g.fillStyle = PRINT.bg; g.fillRect(0, 0, canvas.width, canvas.height);
    g.save(); g.translate(Math.floor((canvas.width - width) / 2), band); g.beginPath(); g.rect(0, 0, width, height); g.clip();
    g.scale(tile.scale, tile.scale); g.translate(-tile.x, -tile.y);
    paintStrokes(g, page.strokes, PRINT, tile); if (page.answer) paintAnswer(g, page.answer, 1, PRINT);
    g.restore();
    if (caption) {
      g.fillStyle = PRINT.dim; g.font = "600 17px sans-serif"; g.textBaseline = "middle"; g.fillText(caption, 12, band / 2);
      g.fillRect(0, band - 1, canvas.width, 1);
    }
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (!data) throw new Error("Could not turn the page into a picture. Your pages are saved.");
    return { type: "image", mimeType: "image/png", data };
  });
}
