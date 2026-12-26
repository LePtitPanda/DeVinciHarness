import type { PluginFrontendContext } from "learnharness-plugin-api";
import { DEFAULT_TOOLS, encodePage, newId, NO_PICK, parseDoc, parsePage, parseTools, type Doc, type Page, type Paper, type Pick, type Question, type Sticker, type Tools } from "./model.ts";

interface Step { strokes: Page["strokes"]; answer: Page["answer"] }
export interface Sheet { page: Page; undo: Step[]; redo: Step[]; view?: { x: number; y: number; z: number } }
/** One question's pages while open in this window. Edits are saved shortly after they happen. */
export class Book {
  at = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private readonly dirty = new Set<string>();
  private docDirty = false;
  private readonly listeners = new Set<() => void>();
  saveError: string | undefined;
  constructor(public doc: Doc, public sheets: Sheet[], private readonly call: PluginFrontendContext["call"], private readonly delay = 400) {}
  static create(call: PluginFrontendContext["call"], init: { sessionId: string; session: string; question: Question; revealed: boolean; pick?: Pick }): Book {
    const now = Date.now(), page: Page = { id: newId(), paper: "grid", strokes: [], answer: null };
    return new Book({ id: newId(), sent: "no", createdAt: now, updatedAt: now, pages: [], ...init, pick: init.pick ?? NO_PICK }, [{ page, undo: [], redo: [] }], call);
  }
  static load(call: PluginFrontendContext["call"], value: unknown): Book {
    const input = value as { doc: unknown; pages: unknown[] }, doc = parseDoc(input.doc);
    return new Book(doc, input.pages.map(page => ({ page: parsePage(page), undo: [], redo: [] })), call);
  }
  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private notify(): void { for (const listener of [...this.listeners]) listener(); }
  get sheet(): Sheet { return this.sheets[this.at]!; }
  get pages(): Page[] { return this.sheets.map(sheet => sheet.page); }
  /** Change ink as one undoable step. */
  edit(change: Partial<Step>, sheet = this.sheet): void { this.begin(sheet); this.apply(change, sheet); }
  begin(sheet = this.sheet): void {
    sheet.undo.push({ strokes: sheet.page.strokes, answer: sheet.page.answer });
    if (sheet.undo.length > 100) sheet.undo.shift();
    sheet.redo = [];
  }
  /** Continue the step opened by begin(), e.g. while dragging. */
  apply(change: Partial<Step>, sheet = this.sheet): void {
    sheet.page = { ...sheet.page, ...change };
    // Only one page can hold the final answer.
    if (change.answer) for (const other of this.sheets) if (other !== sheet && other.page.answer) { other.page = { ...other.page, answer: null }; this.dirty.add(other.page.id); }
    this.touch(sheet);
  }
  step(from: "undo" | "redo"): void {
    const sheet = this.sheet, step = sheet[from].pop();
    if (!step) return;
    sheet[from === "undo" ? "redo" : "undo"].push({ strokes: sheet.page.strokes, answer: sheet.page.answer });
    this.apply(step, sheet);
  }
  setPaper(paper: Paper): void { this.sheet.page = { ...this.sheet.page, paper }; this.dirty.add(this.sheet.page.id); this.later(); }
  /** Not an undoable step, and not an edit of what was sent: only the learner sees it. */
  setSticker(sticker: Sticker | undefined): void { this.sheet.page = { ...this.sheet.page, sticker }; this.dirty.add(this.sheet.page.id); this.later(); }
  addPage(): void {
    this.sheets.push({ page: { id: newId(), paper: this.sheet.page.paper, strokes: [], answer: null }, undo: [], redo: [] });
    this.at = this.sheets.length - 1; this.dirty.add(this.sheet.page.id); this.later();
  }
  setPick(pick: Pick): void { this.update({ pick, sent: this.doc.sent === "no" ? "no" : "edited" }); }
  update(change: Partial<Doc>): void { this.doc = { ...this.doc, ...change }; this.docDirty = true; this.later(); }
  private touch(sheet: Sheet): void {
    this.dirty.add(sheet.page.id);
    if (this.doc.sent === "yes") { this.doc = { ...this.doc, sent: "edited" }; this.docDirty = true; }
    this.later();
  }
  /** Nothing is stored until there is something worth finding again. */
  get worthSaving(): boolean {
    const { pick, sent } = this.doc;
    return sent !== "no" || pick.values.length > 0 || pick.dontKnow || !!pick.other || this.sheets.some(sheet => sheet.page.strokes.length > 0 || sheet.undo.length > 0 || !!sheet.page.sticker);
  }
  private later(): void {
    this.notify(); clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, this.delay);
  }
  flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    return this.saving = this.saving.then(async () => {
      if ((!this.dirty.size && !this.docDirty) || !this.worthSaving) return;
      const ids = [...this.dirty]; this.dirty.clear(); this.docDirty = false;
      this.doc = { ...this.doc, updatedAt: Date.now(), pages: this.pages.map(page => ({ id: page.id, paper: page.paper, ink: page.strokes.length > 0 })) };
      try {
        await this.call("save", { doc: this.doc, pages: this.pages.filter(page => ids.includes(page.id)).map(encodePage) });
        if (this.saveError) { this.saveError = undefined; this.notify(); }
      } catch (error) {
        for (const id of ids) this.dirty.add(id);
        this.docDirty = true; this.saveError = error instanceof Error ? error.message : String(error); this.notify();
      }
    });
  }
}
export class ToolStore {
  value: Tools = DEFAULT_TOOLS;
  constructor(private readonly call: PluginFrontendContext["call"], private readonly report: (error: unknown) => void) {}
  async load(): Promise<void> { const value = await this.call("get-tools"); if (value) this.value = parseTools(value); }
  set(change: Partial<Tools>): void { this.value = { ...this.value, ...change }; void this.call("set-tools", this.value).catch(this.report); }
}
