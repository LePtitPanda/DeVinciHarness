import type { PluginFrontendContext, PluginSessionControl } from "learnharness-plugin-api";
import { button, element, escape, message } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { axes, cleanShape, cut, distance, ellipse, mostlyInside, pageBox, PAPERS, strokeBox, unionBox, type Color, type Page, type Paper, type Point, type Spot, type Sticker, type Stroke } from "./model.ts";
import { colorVar, context, paintAnswer, paintPaper, paintStroke, paintStrokes, readPalette, strokesAdded, trace, type Palette } from "./paint.ts";
import { openSend } from "./send-sheet.ts";
import type { Book, ToolStore } from "./store.ts";

type Tool = "pen" | "hl" | "eraser" | "lasso" | "answer";
type Popover = "pen" | "hl" | "eraser" | "shapes" | "paper" | "question";
export interface PadOptions {
  book: Book;
  tools: ToolStore;
  /** Absent when the lesson is gone: the pages stay editable but cannot be sent. */
  control?: PluginSessionControl;
  onClose(): void;
  onPages(): void;
}
export interface Pad {
  dispose(): void;
  canEdit(): boolean;
  undo(): void;
  redo(): void;
  togglePenEraser(): void;
  toggleFinger(): void;
}
interface Ruler { x: number; y: number; a: number }
interface Gesture {
  kind: "pan" | "ink" | "erase" | "loop" | "move" | "scale" | "slide" | "spin";
  id: number; type: string; at: Point; last: Point; sx: number; sy: number; started: boolean;
  stroke?: Stroke; points?: Point[]; /** Where the pen is heading: painted, never kept. */ ahead?: Point[]; side?: number; clean?: boolean; hold?: ReturnType<typeof setTimeout>;
  loop?: Point[]; forAnswer?: boolean;
  from?: readonly Stroke[]; picked?: Set<Stroke>; box?: { x: number; y: number; w: number; h: number }; answer?: readonly Spot[] | null;
  view?: { x: number; y: number }; ruler?: Ruler; end?: number;
}
const RULER_LENGTH = 560, RULER_WIDTH = 62, MIN_ZOOM = .3, MAX_ZOOM = 5;
const PEN_COLORS: Color[] = ["ink", "red", "blue", "green", "gold"], HL_COLORS: Color[] = ["hl", "red", "blue", "green"];
const COLOR_NAMES: Record<Color, string> = { ink: "Black or white", red: "Red", blue: "Blue", green: "Green", gold: "Gold", hl: "Yellow" };
const PEN_WIDTHS = [1.5, 3, 5, 8], HL_WIDTHS = [14, 24, 36], ERASERS = [["Small", 14], ["Medium", 28], ["Large", 54]] as const;
const dot = (color: Color, size: number) => `<i class="dp-dot" style="background:${colorVar(color)};width:${size}px;height:${size}px"></i>`;

export function mountPad(container: HTMLElement, ctx: PluginFrontendContext, options: PadOptions, signal: AbortSignal): Pad {
  const { book, tools, control } = options, { question } = book.doc, choice = question.mode !== "text";
  /** Options and plugin-owned editors hold the answer themselves, so ink there is always thinking. */
  const inkOnly = choice || question.type.startsWith("plugin-");
  const root = element("div", "dp-pad", `
    <header class="dp-top lh-drag lh-native-window-clearance lh-wco-gutter">
      ${button("close", control ? "Back to the lesson" : "Close", ICONS.close)}
      <button type="button" class="dp-question" data-act="question" aria-expanded="false"><span class="dp-line"></span>${ICONS.down}</button>
      <button type="button" class="dp-text" data-act="pages" title="All pages" aria-label="All pages">${ICONS.pages}<span>Pages</span></button>
      ${control ? `<button type="button" class="dp-text dp-primary" data-act="send" aria-label="Send">${ICONS.send}<span>Send</span></button>` : ""}
    </header>
    <div class="dp-stage">
      <canvas class="dp-base" aria-hidden="true"></canvas>
      <canvas class="dp-live" tabindex="-1" data-plugin-initial-focus aria-label="Drawing page"></canvas>
      <div class="dp-sticker" hidden><div class="dp-sticker-bar" data-drag="move" title="Drag to move the question"><span>Question</span>${button("sticker", "Remove the question from this page", ICONS.close)}</div><div class="dp-sticker-body"></div><i data-drag="size" title="Drag to resize"></i></div>
      <section class="dp-full" hidden></section>
      <div class="dp-float dp-hint" hidden></div>
      <div class="dp-float dp-nav">${button("previous", "Previous page", ICONS.left)}<b></b>${button("next", "Next page", ICONS.right)}${button("paper", "Paper style", ICONS.paper)}</div>
      <div class="dp-float dp-selection" hidden>${(["ink", "red", "blue", "green"] as const).map(c => button(`recolor:${c}`, `Make it ${COLOR_NAMES[c].toLowerCase()}`, dot(c, 18))).join("")}${button("duplicate", "Duplicate", ICONS.copy)}${inkOnly ? "" : button("mark", "Mark as answer", ICONS.answer, "dp-icon dp-gold")}${button("delete", "Delete", ICONS.remove)}</div>
      <div class="dp-float dp-pop" hidden></div>
      <div class="dp-float dp-tools" role="toolbar" aria-label="Drawing tools">
        ${[0, 1, 2].map(i => button(`pen:${i}`, `Pen ${i + 1}: tap again to change it`, "", "dp-icon dp-pen")).join("")}
        ${button("hl", "Highlighter: tap again to change it", ICONS.highlighter)}${button("eraser", "Eraser: tap again to change its size", ICONS.eraser)}${button("lasso", "Lasso: select ink", ICONS.lasso)}${button("shapes", "Shapes and ruler", ICONS.shapes)}
        ${inkOnly ? "" : `<hr><button type="button" class="dp-answer" data-act="answer" title="Circle your final answer">${ICONS.answer}Answer</button>`}<hr>
        ${button("undo", "Undo", ICONS.undo)}${button("redo", "Redo", ICONS.redo)}${button("finger", "", "")}
      </div>
      <div class="dp-toast" role="status" hidden></div>
    </div>`);
  container.append(root);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const act = (name: string) => root.querySelector<HTMLButtonElement>(`[data-act="${name}"]`);
  const base = $<HTMLCanvasElement>(".dp-base"), live = $<HTMLCanvasElement>(".dp-live"), pop = $(".dp-pop"), full = $(".dp-full"), hint = $(".dp-hint"), sticker = $(".dp-sticker"), selectionBar = $(".dp-selection");
  const scope = new AbortController(), off = AbortSignal.any([signal, scope.signal]);
  // Never `desynchronized`: the tablet's WebView can stop showing such a canvas, so ink only appeared once the pen left.
  const g = context(base), over = context(live);
  let tool: Tool = "pen", pen = 0, open: Popover | null = null, selection: Set<Stroke> | null = null, ruler: Ruler | null = null, gesture: Gesture | null = null;
  let palette: Palette = readPalette(root), W = 0, H = 0, raf = 0, baseDirty = true, disposed = false, lastPen = 0, sheet: { dispose(): void } | undefined;
  let drawn: { page: Page; palette: Palette; x: number; y: number; z: number } | undefined;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; x: number; y: number; view: { x: number; y: number; z: number } } | null = null;

  /* ── view and painting ── */
  const view = () => book.sheet.view ??= home();
  function home() {
    const box = pageBox(book.sheet.page);
    if (!box || !W) return { x: 0, y: 0, z: 1 };
    const z = Math.max(MIN_ZOOM, Math.min(1, (W - 40) / (box.x + box.w > W ? box.w : 1)));
    // Reopen where the writing is; leave it where it was written when it fits.
    return box.x >= 0 && box.x + box.w <= W && box.y >= 0 && box.y < H * .6 ? { x: 0, y: 0, z: 1 } : { x: (W - box.w * z) / 2 - box.x * z, y: 76 - box.y * z, z };
  }
  function invalidate(content = true) { baseDirty ||= content; if (!raf && !disposed) raf = requestAnimationFrame(paint); }
  function paint() {
    raf = 0;
    if (!W || !H) return;
    const density = Math.min(devicePixelRatio || 1, 2), v = view(), page = book.sheet.page;
    for (const canvas of [base, live]) if (canvas.width !== Math.round(W * density) || canvas.height !== Math.round(H * density)) {
      canvas.width = Math.round(W * density); canvas.height = Math.round(H * density); baseDirty = true; drawn = undefined;
    }
    if (baseDirty) {
      baseDirty = false;
      const old = drawn, seen = { x: -v.x / v.z, y: -v.y / v.z, w: W / v.z, h: H / v.z };
      const added = old && old.palette === palette && old.x === v.x && old.y === v.y && old.z === v.z ? strokesAdded(old.page, page) : null;
      drawn = { page, palette, ...v };
      if (!added) {
        g.setTransform(density, 0, 0, density, 0, 0); g.fillStyle = palette.bg; g.fillRect(0, 0, W, H); paintPaper(g, page.paper, v, W, H, palette);
      }
      g.setTransform(density * v.z, 0, 0, density * v.z, density * v.x, density * v.y);
      paintStrokes(g, added ?? page.strokes, palette, seen);
      if (page.answer && !added) paintAnswer(g, page.answer, v.z, palette);
    }
    placeSticker();
    over.setTransform(1, 0, 0, 1, 0, 0); over.clearRect(0, 0, live.width, live.height);
    over.setTransform(density * v.z, 0, 0, density * v.z, density * v.x, density * v.y);
    if (gesture?.stroke) paintStroke(over, gesture.ahead?.length ? { ...gesture.stroke, points: [...gesture.stroke.points, ...gesture.ahead] } : gesture.stroke, palette);
    if (gesture?.loop) {
      trace(over, gesture.loop); over.strokeStyle = gesture.forAnswer ? palette.gold : palette.dim; over.lineWidth = 2 / v.z;
      over.setLineDash([7 / v.z, 5 / v.z]); over.stroke(); over.setLineDash([]);
    }
    const box = selected();
    if (box) {
      over.strokeStyle = over.fillStyle = palette.gold; over.lineWidth = 1.5 / v.z; over.setLineDash([6 / v.z, 4 / v.z]); over.strokeRect(box.x, box.y, box.w, box.h); over.setLineDash([]);
      over.beginPath(); over.arc(box.x + box.w, box.y + box.h, 8 / v.z, 0, 7); over.fill();
    }
    if (gesture?.kind === "erase") {
      over.beginPath(); over.arc(gesture.last[0], gesture.last[1], tools.value.eraser / 2 / v.z, 0, 7); over.fillStyle = over.strokeStyle = palette.dim; over.lineWidth = 1.5 / v.z;
      over.globalAlpha = .2; over.fill(); over.globalAlpha = 1; over.stroke();
    }
    if (ruler) paintRuler(ruler, v.z);
    placeSelectionBar(box);
  }
  /* ── the question on the page ── */
  let stickerFilled = false;
  function placeSticker() {
    const at = book.sheet.page.sticker, v = view();
    sticker.hidden = !at;
    if (!at) return;
    if (!stickerFilled) { stickerFilled = true; fillSticker($(".dp-sticker-body")); }
    sticker.style.width = `${at.w}px`; sticker.style.transform = `translate(${v.x + at.x * v.z}px, ${v.y + at.y * v.z}px) scale(${v.z})`;
  }
  let drag: { id: number; size: boolean; x: number; y: number; from: Sticker } | undefined;
  sticker.addEventListener("pointerdown", event => {
    const node = event.target instanceof Element && !event.target.closest("button") ? event.target.closest<HTMLElement>("[data-drag]") : null, from = book.sheet.page.sticker;
    if (!node || !from) return;
    event.preventDefault(); sticker.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, size: node.dataset.drag === "size", x: event.clientX, y: event.clientY, from };
  }, { signal: off });
  sticker.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const z = view().z, dx = (event.clientX - drag.x) / z, dy = (event.clientY - drag.y) / z, { from } = drag;
    book.setSticker(drag.size ? { ...from, w: Math.max(160, Math.min(1600, from.w + dx)) } : { ...from, x: from.x + dx, y: from.y + dy });
  }, { signal: off });
  for (const type of ["pointerup", "pointercancel"] as const) sticker.addEventListener(type, () => { drag = undefined; }, { signal: off });
  function paintRuler(r: Ruler, z: number) {
    over.save(); over.translate(r.x, r.y); over.rotate(r.a); over.fillStyle = palette.card; over.globalAlpha = .6;
    over.fillRect(-RULER_LENGTH / 2, -RULER_WIDTH / 2, RULER_LENGTH, RULER_WIDTH); over.globalAlpha = 1;
    over.strokeStyle = palette.dim; over.lineWidth = 1 / z; over.strokeRect(-RULER_LENGTH / 2, -RULER_WIDTH / 2, RULER_LENGTH, RULER_WIDTH);
    over.beginPath();
    for (let i = 0; i <= RULER_LENGTH; i += 12) { over.moveTo(i - RULER_LENGTH / 2, -RULER_WIDTH / 2); over.lineTo(i - RULER_LENGTH / 2, -RULER_WIDTH / 2 + (i % 60 ? 6 : 13)); }
    over.stroke(); over.fillStyle = palette.gold;
    for (const end of [-1, 1]) { over.beginPath(); over.arc(end * (RULER_LENGTH / 2 - 20), 6, 9, 0, 7); over.fill(); }
    over.fillStyle = palette.dim; over.font = "14px ui-monospace, monospace"; over.textAlign = "center";
    over.fillText(`${Math.round(((-r.a * 180 / Math.PI) % 180 + 180) % 180)}°`, 0, 12); over.restore();
  }
  const selected = () => {
    const box = selection && unionBox([...selection].map(strokeBox));
    return box ? { x: box.x - 8, y: box.y - 8, w: box.w + 16, h: box.h + 16 } : null;
  };
  function placeSelectionBar(box: ReturnType<typeof selected>) {
    selectionBar.hidden = !box || !!gesture;
    if (!box || gesture) return;
    const v = view(), w = selectionBar.offsetWidth;
    let y = box.y * v.z + v.y - 60;
    if (y < 8) y = Math.min(H - 130, (box.y + box.h) * v.z + v.y + 18);
    selectionBar.style.left = `${Math.max(8, Math.min(W - w - 8, (box.x + box.w / 2) * v.z + v.x - w / 2))}px`;
    selectionBar.style.top = `${Math.max(8, y)}px`;
  }

  /* ── controls ── */
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function toast(text: string) {
    const node = $(".dp-toast"); node.textContent = text; node.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
  }
  function shut() { open = null; pop.hidden = full.hidden = true; act("question")!.setAttribute("aria-expanded", "false"); act("shapes")!.setAttribute("aria-pressed", "false"); }
  const press = (name: string, on: boolean) => act(name)?.setAttribute("aria-pressed", String(on));
  let shownError: string | undefined;
  function refresh() {
    const { pens, finger } = tools.value, current = book.sheet;
    pens.forEach((item, i) => { const node = act(`pen:${i}`)!; node.innerHTML = dot(item.color, 9 + item.width * 1.7); node.setAttribute("aria-pressed", String(tool === "pen" && pen === i)); });
    for (const name of ["hl", "eraser", "lasso", "answer"] as const) press(name, tool === name);
    act("undo")!.disabled = !current.undo.length; act("redo")!.disabled = !current.redo.length;
    const toggle = act("finger")!, label = finger ? "Finger draws: tap to make it move the page" : "Finger moves the page: tap to make it draw";
    toggle.innerHTML = finger ? ICONS.finger : ICONS.hand; toggle.title = label; toggle.setAttribute("aria-label", label);
    $(".dp-nav b").textContent = `${book.at + 1} / ${book.sheets.length}`;
    act("previous")!.disabled = book.at === 0;
    const next = act("next")!, last = book.at === book.sheets.length - 1;
    next.innerHTML = last ? ICONS.plus : ICONS.right; next.title = last ? "Add a page" : "Next page"; next.setAttribute("aria-label", next.title);
    hint.hidden = !(tool === "answer" || (tool === "lasso" && !selection) || (!current.page.strokes.length && !current.page.sticker)) || !!gesture;
    hint.textContent = tool === "answer" ? "Draw a loop around your final answer. Everything outside it is sent as your thinking."
      : tool === "lasso" ? "Draw a loop around ink to move, resize, recolour or copy it."
      : "Write anywhere. Hold still at the end of a stroke to turn it into a clean line, circle or box.";
    if (book.saveError && book.saveError !== shownError) toast(`Could not save this page: ${book.saveError}`);
    shownError = book.saveError;
    invalidate();
  }
  function choose(next: Tool) { tool = next; selection = null; shut(); refresh(); }
  function show(kind: Popover) {
    if (open === kind) { shut(); return; }
    shut(); open = kind;
    if (kind === "question") { full.hidden = false; act("question")!.setAttribute("aria-expanded", "true"); renderQuestion(); return; }
    pop.className = `dp-float dp-pop${kind === "paper" ? " dp-pop-paper" : ""}`;
    if (kind === "pen" || kind === "hl") {
      const item = kind === "pen" ? tools.value.pens[pen]! : tools.value.highlighter;
      pop.innerHTML = `<h3>Colour</h3><div class="dp-row">${(kind === "pen" ? PEN_COLORS : HL_COLORS).map(c => `<button type="button" class="dp-swatch" data-act="color:${c}" aria-label="${COLOR_NAMES[c]}" aria-pressed="${item.color === c}">${dot(c, 24)}</button>`).join("")}</div>
        <h3>Thickness</h3><div class="dp-row">${(kind === "pen" ? PEN_WIDTHS : HL_WIDTHS).map((w, i) => `<button type="button" class="dp-swatch" data-act="width:${w}" aria-label="Thickness ${i + 1}" aria-pressed="${item.width === w}"><i style="width:26px;height:${kind === "pen" ? w * 1.4 : w * .6}px;border-radius:9px;background:${colorVar(item.color)}"></i></button>`).join("")}</div>${kind === "pen" ? "<p>Saved as one of your three pens.</p>" : ""}`;
    } else if (kind === "eraser") {
      pop.innerHTML = `<h3>Eraser size</h3><div class="dp-row">${ERASERS.map(([name, size]) => `<button type="button" class="dp-swatch" data-act="size:${size}" aria-label="${name}" aria-pressed="${tools.value.eraser === size}">${dot("ink", size / 2)}</button>`).join("")}</div>`;
    } else if (kind === "shapes") {
      press("shapes", true);
      pop.innerHTML = `<button type="button" class="dp-item" data-act="ruler" aria-pressed="${!!ruler}">${ICONS.ruler}${ruler ? "Put the ruler away" : "Ruler"}</button><button type="button" class="dp-item" data-act="axes">${ICONS.axes}Insert graph axes</button><p>For lines, circles and boxes: draw one and hold still for half a second.</p>`;
    } else pop.innerHTML = `<h3>Paper for this page</h3><div class="dp-segments">${PAPERS.map(p => `<button type="button" data-act="paper:${p}" aria-pressed="${book.sheet.page.paper === p}">${p[0]!.toUpperCase()}${p.slice(1)}</button>`).join("")}</div>`;
    pop.hidden = false;
  }

  /* ── the question ── */
  let questionScope: AbortController | undefined;
  function markdown(parent: HTMLElement, text: string, scope: AbortSignal, className = "") {
    const node = element("div", className); parent.append(node);
    if (text) ctx.ui.mountMarkdown(node, { text }, { signal: scope });
  }
  function renderQuestion() {
    questionScope?.abort(); questionScope = new AbortController();
    const scope = AbortSignal.any([off, questionScope.signal]), pick = book.doc.pick;
    full.replaceChildren(); full.append(element("div", "dp-label", escape(question.label + (question.mode === "multi-select" ? " · select all that apply" : ""))));
    if (!question.text) { full.append(element("p", "dp-dim", "A free page. It is sent as a normal message in this lesson.")); return; }
    full.append(element("div", "dp-row dp-stick", `<button type="button" class="dp-text dp-outline" data-act="sticker">${ICONS.pin}${book.sheet.page.sticker ? "Remove from page" : "Put on page"}</button>`));
    markdown(full, question.text, scope, "dp-statement");
    markdown(full, question.context, scope, "dp-dim");
    const option = (name: string, on: boolean) => {
      const node = element("button", "dp-option"); node.type = "button"; node.dataset.act = name; node.dataset.multiple = String(question.mode === "multi-select"); node.setAttribute("aria-pressed", String(on)); full.append(node); return node;
    };
    if (choice) {
      question.options.forEach((item, i) => {
        const body = element("div"); option(`pick:${i}`, pick.values.includes(item.value)).append(body);
        markdown(body, item.label, scope); if (item.description && question.kind !== "quiz") markdown(body, item.description, scope, "dp-dim");
      });
      if (question.kind === "quiz") option("pick:unknown", pick.dontKnow).append("I don't know");
      if (question.kind === "ask") {
        option("pick:other", pick.other !== null).append("Other…");
        if (pick.other !== null) {
          const field = element("input", "dp-field"); field.value = pick.other; field.placeholder = "Your own answer"; field.setAttribute("aria-label", "Your own answer");
          field.oninput = () => book.setPick({ ...book.doc.pick, other: field.value }); full.append(field);
        }
      }
    } else full.append(element("p", "dp-dim", escape(`From “${book.doc.session}”`)));
  }
  function fillSticker(body: HTMLElement) {
    markdown(body, question.text, off, "dp-statement"); markdown(body, question.context, off, "dp-dim");
    for (const item of question.options) markdown(body, item.label, off, "dp-sticker-option");
  }
  function toggleSticker() {
    const v = view(), w = Math.min(460, W - 32) / v.z;
    book.setSticker(book.sheet.page.sticker ? undefined : { x: (16 - v.x) / v.z, y: (76 - v.y) / v.z, w: Math.max(160, Math.min(1600, w)) });
    shut(); refresh();
  }
  function setPick(name: string) {
    const pick = book.doc.pick, multi = question.mode === "multi-select";
    if (name === "unknown") book.setPick({ values: [], dontKnow: !pick.dontKnow, other: null });
    else if (name === "other") book.setPick({ values: multi ? pick.values : [], dontKnow: false, other: pick.other === null ? "" : null });
    else {
      const value = question.options[Number(name)]!.value, on = pick.values.includes(value);
      book.setPick({ dontKnow: false, other: multi ? pick.other : null, values: multi ? (on ? pick.values.filter(item => item !== value) : [...pick.values, value]) : on ? [] : [value] });
    }
    renderQuestion();
    if (name === "other") full.querySelector<HTMLInputElement>(".dp-field")?.focus();
  }
  const lineScope = new AbortController();
  function renderLine() {
    const line = $(".dp-line"); line.replaceChildren();
    if (!book.doc.revealed) line.textContent = "Check your understanding: tap to see the question";
    else if (question.text) markdown(line, question.text, AbortSignal.any([off, lineScope.signal]));
    else line.textContent = `Free page · ${book.doc.session}`;
  }

  /* ── actions ── */
  function turnTo(at: number) { book.at = at; selection = null; ruler = null; shut(); refresh(); }
  function restep(which: "undo" | "redo") { if (gesture) return; book.step(which); selection = null; refresh(); }
  function changeTool(change: Partial<{ color: Color; width: number }>) {
    const { pens, highlighter } = tools.value, kind = tool === "hl" ? "hl" : "pen";
    tools.set(kind === "hl" ? { highlighter: { ...highlighter, ...change } } : { pens: pens.map((item, i) => i === pen ? { ...item, ...change } : item) });
    open = null; show(kind); refresh();
  }
  function toggleFinger() {
    tools.set({ finger: !tools.value.finger });
    toast(tools.value.finger ? "One finger draws, two fingers move and zoom" : "Fingers move the page, only the pen draws"); refresh();
  }
  function centre(): Spot { const v = view(); return [(W / 2 - v.x) / v.z, (H / 2 - v.y) / v.z]; }
  function remove() { const gone = selection!; book.edit({ strokes: book.sheet.page.strokes.filter(s => !gone.has(s)) }); selection = null; refresh(); }
  function perform(name: string) {
    const [verb, value = ""] = name.split(/:(.*)/s) as [string, string?];
    const page = book.sheet.page;
    switch (verb) {
      case "close": options.onClose(); break;
      case "pages": options.onPages(); break;
      case "question":
        if (!book.doc.revealed) { book.update({ revealed: true }); renderLine(); }
        show("question"); break;
      case "pick": setPick(value); break;
      case "sticker": toggleSticker(); break;
      case "send": send(); break;
      case "pen": if (tool === "pen" && pen === Number(value)) show("pen"); else { pen = Number(value); choose("pen"); } break;
      case "hl": if (tool === "hl") show("hl"); else choose("hl"); break;
      case "eraser": if (tool === "eraser") show("eraser"); else choose("eraser"); break;
      case "size": tools.set({ eraser: Number(value) }); open = null; show("eraser"); break;
      case "lasso": choose("lasso"); break;
      case "answer": choose(tool === "answer" ? "pen" : "answer"); break;
      case "shapes": show("shapes"); break;
      case "paper": if (value) { book.setPaper(value as Paper); shut(); refresh(); } else show("paper"); break;
      case "color": changeTool({ color: value as Color }); break;
      case "width": changeTool({ width: Number(value) }); break;
      case "undo": case "redo": restep(verb); break;
      case "finger": toggleFinger(); break;
      case "previous": if (book.at) turnTo(book.at - 1); break;
      case "next": if (book.at < book.sheets.length - 1) turnTo(book.at + 1); else { book.addPage(); turnTo(book.at); } break;
      case "ruler": { const [x, y] = centre(); ruler = ruler ? null : { x, y, a: -Math.PI / 12 }; shut(); refresh(); break; }
      case "axes": { const [x, y] = centre(), added = axes(x - 120, y + 60, 240, 180); book.edit({ strokes: [...page.strokes, ...added] }); choose("lasso"); selection = new Set(added); refresh(); break; }
      case "recolor": if (selection) {
        const swap = new Map([...selection].map(s => [s, { ...s, color: value as Color }]));
        book.edit({ strokes: page.strokes.map(s => swap.get(s) ?? s) }); selection = new Set(swap.values()); refresh();
      } break;
      case "duplicate": if (selection) {
        const copies = [...selection].map(s => ({ ...s, points: s.points.map(([x, y, p]): Point => [x + 26, y + 26, p]) }));
        book.edit({ strokes: [...page.strokes, ...copies] }); selection = new Set(copies); refresh();
      } break;
      case "mark": { const box = selected(); if (box) {
        book.edit({ answer: ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w * .68 + 6, box.h * .68 + 6) }); selection = null; toast("Marked as your answer"); refresh();
      } break; }
      case "delete": if (selection) remove(); break;
    }
  }
  function send() {
    shut();
    if (!control) return;
    if (!book.doc.revealed) { perform("question"); toast("Read the question before you send"); return; }
    try { sheet = openSend(ctx, control, book, palette, off, { closed: () => { sheet = undefined; }, done: options.onClose }); } catch (error) { toast(message(error)); }
  }
  root.addEventListener("click", event => {
    const node = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-act]") : null;
    if (node && !(node as HTMLButtonElement).disabled) perform(node.dataset.act!);
  }, { signal: off });

  /* ── pen, finger and mouse ── */
  const world = (event: PointerEvent): Point => {
    const rect = live.getBoundingClientRect(), v = view();
    return [(event.clientX - rect.left - v.x) / v.z, (event.clientY - rect.top - v.y) / v.z, event.pointerType === "pen" && event.pressure > 0 ? event.pressure : .5];
  };
  const onRuler = (p: Point | Spot): Spot => { const u = p[0] - ruler!.x, v = p[1] - ruler!.y, c = Math.cos(ruler!.a), s = Math.sin(ruler!.a); return [u * c + v * s, -u * s + v * c]; };
  const alongRuler = (p: Point, side: number): Point => {
    const x = onRuler(p)[0], y = side * (RULER_WIDTH / 2 + 2), c = Math.cos(ruler!.a), s = Math.sin(ruler!.a);
    return [ruler!.x + x * c - y * s, ruler!.y + x * s + y * c, p[2]];
  };
  function waitForHold(current: Gesture) {
    clearTimeout(current.hold);
    current.hold = setTimeout(() => {
      if (gesture !== current || current.side || !current.points) return;
      const points = cleanShape(current.points);
      current.ahead = undefined; invalidate(false);
      if (points) { current.points = points; current.stroke = { ...current.stroke!, points }; current.clean = true; navigator.vibrate?.(12); }
    }, 480);
  }
  function erase(current: Gesture, to: Point) {
    const page = book.sheet.page, radius = tools.value.eraser / 2 / view().z, strokes = page.strokes.flatMap(s => cut(s, current.last, to, radius));
    const loop = page.answer, hitLoop = !!loop && loop.some((p, i) => distance(p, current.last, to) < radius || distance(to, loop[Math.max(0, i - 1)]!, p) < radius);
    current.last = to; invalidate(false);
    if (strokes.length === page.strokes.length && strokes.every((s, i) => s === page.strokes[i]) && !hitLoop) return;
    if (!current.started) { book.begin(); current.started = true; }
    book.apply({ strokes, ...(hitLoop ? { answer: null } : {}) }); invalidate();
  }
  /** A gesture that turned out to be a palm or the first finger of a pinch leaves no mark. */
  function cancelGesture() {
    if (!gesture) return;
    clearTimeout(gesture.hold);
    if (gesture.started && gesture.kind !== "pan") { book.step("undo"); book.sheet.redo.pop(); if (gesture.picked) selection = gesture.picked; }
    gesture = null; refresh();
  }
  live.addEventListener("pointerdown", event => {
    event.preventDefault(); live.focus({ preventScroll: true });
    if (open) shut();
    if (event.pointerType === "pen") {
      lastPen = event.timeStamp;
      // The pen wins over a palm that landed first.
      if (gesture && gesture.type === "touch") cancelGesture();
      touches.clear(); pinch = null;
      if (!tools.value.penSeen) { tools.set({ penSeen: true, finger: false }); toast("Pen found: fingers now move the page"); refresh(); }
    }
    if (event.pointerType === "touch") {
      if (gesture?.type === "pen" || event.timeStamp - lastPen < 400) return;
      // The first finger down: any other was lifted without the pad hearing of it.
      if (event.isPrimary) { touches.clear(); pinch = null; if (gesture) end(); }
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size > 2) return;
      if (touches.size === 2) {
        cancelGesture();
        const [a, b] = [...touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
        pinch = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, view: { ...view() } }; return;
      }
    }
    // One pen or mouse cannot come down twice: its last lift was missed, and waiting for it would block all writing.
    if (gesture && gesture.type === event.pointerType && event.pointerType !== "touch") end();
    if (gesture) return;
    try { live.setPointerCapture(event.pointerId); } catch { /* The pointer already left. */ }
    const at = world(event), start = { id: event.pointerId, type: event.pointerType, at, last: at, sx: event.clientX, sy: event.clientY, started: false };
    if (event.button === 1 || (event.button === 2 && event.pointerType === "mouse") || (event.pointerType === "touch" && !tools.value.finger)) { gesture = { ...start, kind: "pan", view: { ...view() } }; hint.hidden = true; return; }
    let side = 0;
    if (ruler) {
      const [x, y] = onRuler(at);
      if (Math.abs(x) < RULER_LENGTH / 2 && Math.abs(y) < RULER_WIDTH / 2) { gesture = { ...start, kind: Math.abs(x) > RULER_LENGTH / 2 - 44 ? "spin" : "slide", ruler: { ...ruler }, end: Math.sign(x) }; return; }
      if (Math.abs(x) < RULER_LENGTH / 2 && Math.abs(y) - RULER_WIDTH / 2 < 26) side = Math.sign(y);
    }
    const using: Tool = event.buttons & 34 ? "eraser" : tool; // 32: the pen's eraser end; 2: the button on its side
    if (using === "pen" || using === "hl") {
      const item = using === "pen" ? tools.value.pens[pen]! : tools.value.highlighter, points = [side ? alongRuler(at, side) : at];
      selection = null; gesture = { ...start, kind: "ink", side, points, stroke: { tool: using, color: item.color, width: item.width, points } }; waitForHold(gesture);
    } else if (using === "eraser") { selection = null; gesture = { ...start, kind: "erase" }; erase(gesture, at); }
    else {
      const box = using === "lasso" ? selected() : null, picked = selection;
      if (box && picked && Math.hypot(at[0] - box.x - box.w, at[1] - box.y - box.h) < 22 / view().z) gesture = { ...start, kind: "scale", box, from: book.sheet.page.strokes, picked };
      else if (box && picked && at[0] > box.x && at[0] < box.x + box.w && at[1] > box.y && at[1] < box.y + box.h) gesture = { ...start, kind: "move", from: book.sheet.page.strokes, picked };
      else { selection = null; gesture = { ...start, kind: "loop", loop: [at], forAnswer: using === "answer" }; }
    }
    hint.hidden = true; invalidate(false);
  }, { signal: off });
  function zoomTo(z: number, x: number, y: number, from = view()) {
    const v = view(), next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z)), k = next / from.z;
    const fx = from.x, fy = from.y; v.x = x - (x - fx) * k; v.y = y - (y - fy) * k; v.z = next;
  }
  live.addEventListener("pointermove", event => {
    if (event.pointerType === "pen") lastPen = event.timeStamp;
    if (touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch) {
        if (touches.size !== 2) return;
        const [a, b] = [...touches.values()] as [{ x: number; y: number }, { x: number; y: number }], rect = live.getBoundingClientRect();
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, v = view();
        zoomTo(pinch.view.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance, pinch.x - rect.left, pinch.y - rect.top, pinch.view);
        v.x += x - pinch.x; v.y += y - pinch.y; invalidate(); return;
      }
    }
    // Hovering, so a lift was missed.
    if (gesture && gesture.type === event.pointerType && event.pointerType !== "touch" && event.buttons === 0) { end(); return; }
    const current = gesture;
    if (!current || current.id !== event.pointerId) return;
    if (current.kind === "pan") { const v = view(); v.x = current.view!.x + event.clientX - current.sx; v.y = current.view!.y + event.clientY - current.sy; invalidate(); return; }
    if (current.kind === "ink") {
      if (current.clean) return;
      const parts = event.getCoalescedEvents?.() ?? [], points = current.points!;
      for (const part of parts.length ? parts : [event]) {
        const p = current.side ? alongRuler(world(part), current.side) : world(part), last = points.at(-1)!;
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) * view().z >= .6) points.push(p);
      }
      if (event.pointerType === "pen" && !current.side) {
        const pressure = points.at(-1)![2];
        current.ahead = event.getPredictedEvents?.().map(part => { const [x, y] = world(part); return [x, y, pressure]; });
      }
      if (Math.hypot(event.clientX - current.sx, event.clientY - current.sy) > 5) { current.sx = event.clientX; current.sy = event.clientY; waitForHold(current); }
      invalidate(false); return;
    }
    const p = world(event);
    if (current.kind === "erase") { erase(current, p); return; }
    if (current.kind === "loop") current.loop!.push(p);
    else if (current.kind === "slide") ruler = { ...ruler!, x: current.ruler!.x + p[0] - current.at[0], y: current.ruler!.y + p[1] - current.at[1] };
    else if (current.kind === "spin") {
      const a = Math.atan2((p[1] - ruler!.y) * current.end!, (p[0] - ruler!.x) * current.end!), step = Math.PI / 12, near = Math.round(a / step) * step;
      ruler = { ...ruler!, a: Math.abs(a - near) < .03 ? near : a };
    } else {
      const box = current.box, k = box ? Math.max(.15, Math.max((p[0] - box.x) / box.w, (p[1] - box.y) / box.h)) : 1, dx = p[0] - current.at[0], dy = p[1] - current.at[1];
      const moved = new Map([...current.picked!].map(s => [s, { ...s, width: box ? Math.min(200, s.width * k) : s.width,
        points: s.points.map((q): Point => box ? [box.x + (q[0] - box.x) * k, box.y + (q[1] - box.y) * k, q[2]] : [q[0] + dx, q[1] + dy, q[2]]) }]));
      if (!current.started) { book.begin(); current.started = true; }
      book.apply({ strokes: current.from!.map(s => moved.get(s) ?? s) }); selection = new Set(moved.values()); invalidate(); return;
    }
    invalidate(false);
  }, { signal: off });
  function finish(event: PointerEvent) {
    touches.delete(event.pointerId); if (touches.size < 2) pinch = null;
    const current = gesture;
    if (!current || current.id !== event.pointerId) return;
    if (event.type === "pointercancel" && event.pointerType === "touch") { cancelGesture(); return; }
    end();
  }
  /** Keep what the current gesture made. */
  function end() {
    const current = gesture;
    if (!current) return;
    clearTimeout(current.hold); gesture = null;
    const page = book.sheet.page;
    if (current.kind === "ink") book.edit({ strokes: [...page.strokes, { ...current.stroke!, points: [...current.points!] }] });
    else if (current.kind === "loop" && current.loop!.length > 4) {
      const picked = page.strokes.filter(s => mostlyInside(s, current.loop!));
      if (!picked.length) toast(current.forAnswer ? "Circle some writing to mark it as your answer" : "Nothing inside the loop");
      else if (current.forAnswer) { book.edit({ answer: current.loop!.map(([x, y]) => [x, y] as const) }); tool = "pen"; toast("Marked as your answer. Everything else is your thinking"); }
      else selection = new Set(picked);
    }
    refresh();
  }
  live.addEventListener("pointerup", finish, { signal: off }); live.addEventListener("pointercancel", finish, { signal: off });
  live.addEventListener("contextmenu", event => event.preventDefault(), { signal: off });
  live.addEventListener("wheel", event => {
    event.preventDefault();
    const rect = live.getBoundingClientRect(), v = view();
    if (event.ctrlKey || event.metaKey) zoomTo(v.z * Math.exp(-event.deltaY * .006), event.clientX - rect.left, event.clientY - rect.top, { ...v });
    else { v.x -= event.deltaX; v.y -= event.deltaY; }
    invalidate();
  }, { passive: false, signal: off });
  root.addEventListener("keydown", event => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selection && !gesture) { event.preventDefault(); remove(); }
  }, { signal: off });

  /* ── life ── */
  const resize = new ResizeObserver(() => {
    const first = !W; W = live.clientWidth; H = live.clientHeight;
    if (first && !book.sheet.page.strokes.length) book.sheet.view = undefined;
    invalidate();
  });
  resize.observe(live);
  const theme = new MutationObserver(() => { palette = readPalette(root); invalidate(); });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  const unlisten = book.onChange(() => { if (!gesture) refresh(); });
  const leaving = () => { if (document.visibilityState === "hidden") void book.flush(); };
  document.addEventListener("visibilitychange", leaving, { signal: off });
  renderLine(); refresh();
  const canEdit = () => !disposed && !gesture && !sheet && !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement);
  return {
    dispose() {
      if (disposed) return;
      disposed = true; cancelAnimationFrame(raf); clearTimeout(toastTimer); clearTimeout(gesture?.hold); gesture = null;
      sheet?.dispose(); resize.disconnect(); theme.disconnect(); unlisten(); scope.abort(); root.remove(); void book.flush();
    },
    canEdit, undo: () => restep("undo"), redo: () => restep("redo"), togglePenEraser: () => choose(tool === "eraser" ? "pen" : "eraser"), toggleFinger,
  };
}
