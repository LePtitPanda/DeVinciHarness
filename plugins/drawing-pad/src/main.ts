import type { PluginAction, PluginActionContext, PluginFrontendContext, PluginSessionControl } from "learnharness-plugin-api";
import { element, message } from "./dom.ts";
import { ICONS } from "./icons.ts";
import { mountLibrary } from "./library.ts";
import { occurrenceKey, parsePage, type Doc } from "./model.ts";
import { mountPad, type Pad } from "./pad.ts";
import { pictures } from "./paint.ts";
import { questionFor, startingPick } from "./question.ts";
import { attach, inputOccurrence } from "./send.ts";
import { attached, markSent, sameInk } from "./send-sheet.ts";
import { Book, ToolStore } from "./store.ts";

const SESSIONS: ("teaching" | "practice")[] = ["teaching", "practice"];
export async function activate(ctx: PluginFrontendContext): Promise<void> {
  const report = (error: unknown) => { if (!ctx.signal.aborted) console.error("Drawing Pad:", error); };
  const tools = new ToolStore(ctx.call, report), books = new Map<string, Book>();
  let open: { sessionId: string | undefined; controller: AbortController; pad?: Pad } | undefined;
  let wanted: Doc | undefined; // A page chosen in Pages, opened once its lesson is in front.
  const close = () => { const current = open; open = undefined; current?.pad?.dispose(); current?.controller.abort(); ctx.refreshActions(); };
  ctx.cleanup(() => { close(); attached.clear(); });

  /** Keep this window's undo history, unless another window saved newer work. */
  async function load(read: () => Promise<{ doc: Doc } | null>, matching: (doc: Doc) => boolean): Promise<Book | undefined> {
    const mine = [...books.values()].filter(book => matching(book.doc)).sort((a, b) => b.doc.updatedAt - a.doc.updatedAt)[0];
    await mine?.flush();
    const saved = await read();
    if (mine && (!saved || mine.saveError || (saved.doc.id === mine.doc.id && saved.doc.updatedAt <= mine.doc.updatedAt))) return mine;
    return saved ? Book.load(ctx.call, saved) : undefined;
  }
  function show(control: PluginSessionControl | undefined, loading: Promise<Book>): void {
    close();
    const controller = new AbortController(), current: NonNullable<typeof open> = { sessionId: control?.sessionId, controller };
    open = current;
    const leave = () => { if (open === current) close(); };
    const props = { title: "Drawing page", background: "opaque" as const, fullScreen: true, onClose: leave, content(container: HTMLElement, signal: AbortSignal) {
      const status = element("div", "dp-loading", `<p role="status">Opening your page…</p><button type="button" class="dp-text dp-outline">Close</button>`);
      status.querySelector("button")!.onclick = leave; container.append(status);
      loading.then(book => {
        if (signal.aborted) return;
        books.set(book.doc.id, book); status.remove();
        const pad = mountPad(container, ctx, { book, tools, control, onClose: leave, onPages: () => { leave(); ctx.app.openView("pages"); } }, signal);
        current.pad = pad; signal.addEventListener("abort", () => { pad.dispose(); }, { once: true }); ctx.refreshActions();
      }).catch(error => { status.querySelector("p")!.textContent = `Could not open the page: ${message(error)}`; });
    } };
    try { if (control) ctx.ui.openSurface(control.surfaceTarget, props, { signal: controller.signal }); else ctx.ui.openSurface(props, { signal: controller.signal }); }
    catch (error) { leave(); throw error; }
  }
  function toggle(context: Extract<PluginActionContext, { surface: "session" }>): void {
    if (open?.sessionId === context.sessionId) { close(); return; }
    const control = ctx.sessions.current();
    if (!control || control.sessionId !== context.sessionId) throw new Error("This lesson is not ready yet. Try again.");
    const view = context.view, occurrence = inputOccurrence(view.input) ?? null, key = occurrence && occurrenceKey(occurrence);
    show(control, load(() => ctx.call("find", { sessionId: view.sessionId, occurrence }), doc => doc.sessionId === view.sessionId &&
      (key ? !!doc.question.occurrence && occurrenceKey(doc.question.occurrence) === key : !doc.question.occurrence && doc.sent === "no"))
      .then(book => {
        if (!book) return Book.create(ctx.call, { sessionId: view.sessionId, session: view.title, ...questionFor(view.input), pick: startingPick(view.input) });
        if (!book.doc.revealed && questionFor(view.input).revealed) book.update({ revealed: true });
        return book;
      }));
  }
  const reopen = (control: PluginSessionControl | undefined, doc: Doc) => show(control, load(() => ctx.call("get", { id: doc.id }), item => item.id === doc.id).then(book => book!));
  ctx.sessions.onActive(session => {
    const doc = wanted; wanted = undefined;
    if (doc && doc.sessionId === session.sessionId) reopen(session, doc);
  });

  await tools.load().catch(report); // Default pens are fine when the saved ones cannot be read.
  if (ctx.signal.aborted) return;
  const editing = (context: PluginActionContext) => context.surface === "session" && open?.sessionId === context.sessionId && open.pad?.canEdit() ? open.pad : undefined;
  const editAction = (id: string, name: string, defaultBinding: string, run: (pad: Pad) => void): PluginAction => ({
    id, name, shortcut: { scope: { sessions: SESSIONS }, defaultBinding } as PluginAction["shortcut"],
    disabled: context => !editing(context), run(context) { const pad = editing(context); if (pad) run(pad); },
  });
  ctx.registerAction({ id: "draw", name: "Draw", icon: ICONS.pen, shortcut: { scope: { sessions: SESSIONS }, defaultBinding: "mod+shift+d" }, run(context) { if (context.surface === "session") toggle(context); } });
  ctx.registerAction(editAction("undo", "Undo drawing", "mod+z", pad => pad.undo()));
  ctx.registerAction(editAction("redo", "Redo drawing", "mod+shift+z", pad => pad.redo()));
  ctx.registerAction(editAction("toggle-pen-eraser", "Toggle pen/eraser", "mod+shift+e", pad => pad.togglePenEraser()));
  ctx.registerAction(editAction("hand", "Finger draws or moves the page", "mod+shift+h", pad => pad.toggleFinger()));
  ctx.placeAction({ id: "session-draw", actionId: "draw", location: "top-bar", sessions: SESSIONS });
  ctx.registerView({ id: "pages", name: "Pages", mount(container, signal) {
    mountLibrary(container, ctx, signal, (doc, lesson) => {
      if (!lesson) { reopen(undefined, doc); return; }
      wanted = doc; ctx.app.openSession(doc.sessionId);
    });
  } });
  ctx.registerAction({ id: "open-pages", name: "Pages", icon: ICONS.pages, run() { wanted = undefined; ctx.app.openView("pages"); } });
  ctx.placeAction({ id: "sidebar-pages", actionId: "open-pages", location: "sidebar" });
  // The tablet's Attach menu: choose a page, and the app receives it as pictures.
  ctx.registerAction({ id: "attach-page", name: "Attach a drawn page", run() {
    const dialog = ctx.ui.openDialog({ title: "Attach a drawn page", content(container, signal) {
      container.classList.add("dp-chooser");
      mountLibrary(container, ctx, signal, doc => {
        void ctx.call<{ pages: unknown[] }>("get", { id: doc.id }).then(value => {
          const files = value.pages.map(parsePage).flatMap(page => pictures(page)).map((picture, i) =>
            new File([Uint8Array.from(atob(picture.data), c => c.charCodeAt(0))], `Drawn page ${i + 1}.png`, { type: picture.mimeType }));
          dialog.dispose(); if (files.length) (window as { onlhpages?: (files: File[]) => void }).onlhpages?.(files);
        }).catch(report);
      }, true);
    } }, { signal: ctx.signal });
  } });
  // Plugin-owned editors submit themselves; an added page rides along as thinking.
  ctx.registerSubmissionInterceptor({ id: "drawing", intercept(input, context) {
    const item = attached.get(context.sessionId), mine = item?.book.doc.question.occurrence;
    if (!item || !mine || (context.type !== "plugin-question-answer" && context.type !== "plugin-problem-submission")) return;
    const now = context.type === "plugin-question-answer" ? context.question.occurrence : context.problem.occurrence;
    if (occurrenceKey(now) !== occurrenceKey(mine)) return;
    const ink = item.book.pages, { pick } = item.book.doc;
    if (item.transcript && !sameInk(item.transcript.ink, ink)) throw new Error("Your drawing changed after it was transcribed. Open it with Draw and add it again.");
    const result = attach(input, { images: item.transcript === undefined ? ink.flatMap(page => pictures({ ...page, answer: null }, "My thinking")) : [], transcript: item.transcript?.text }, (context.channels as readonly string[]).includes("thinking"));
    context.onAccepted(() => { attached.delete(context.sessionId); markSent(item.book, ink, pick); });
    return result;
  } });
}
