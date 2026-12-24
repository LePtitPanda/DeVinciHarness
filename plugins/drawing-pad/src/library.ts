import type { PluginFrontendContext } from "learnharness-plugin-api";
import { element, escape, message } from "./dom.ts";
import { parseDoc, parsePage, type Doc } from "./model.ts";
import { paintPreview, readPalette } from "./paint.ts";

type Item = { doc: Doc; lesson: boolean };
type Filter = "all" | "unsent" | "sent";
const STATE = { no: "Not sent", yes: "Sent", edited: "Sent, then edited" } as const;
export function when(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
export function matches({ doc }: Item, search: string, filter: Filter): boolean {
  return (filter === "all" || (filter === "sent") === (doc.sent === "yes")) && `${doc.question.text}\n${doc.session}`.toLowerCase().includes(search.trim().toLowerCase());
}
export function mountLibrary(container: HTMLElement, ctx: PluginFrontendContext, signal: AbortSignal, open: (doc: Doc, lesson: boolean) => void, choosing = false): void {
  const root = element("div", "dp-library", `<div class="dp-bar"><input type="search" class="dp-field" placeholder="Search questions and lessons" aria-label="Search pages">
    <div class="dp-segments">${(["all", "unsent", "sent"] as const).map((name, i) => `<button type="button" data-filter="${name}" aria-pressed="${!i}">${["All", "Not sent", "Sent"][i]}</button>`).join("")}</div></div>
    <p class="dp-dim" role="status">Loading…</p><div class="dp-grid"></div>`);
  container.append(root);
  const grid = root.querySelector<HTMLElement>(".dp-grid")!, status = root.querySelector<HTMLElement>("[role=status]")!, search = root.querySelector("input")!;
  let items: Item[] = [], filter: Filter = "all", scope = new AbortController();
  // Page ink loads only for cards that scroll into view.
  const waiting = new Map<Element, Doc>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const doc = entry.isIntersecting ? waiting.get(entry.target) : undefined;
      if (!doc) continue;
      observer.unobserve(entry.target); waiting.delete(entry.target);
      void ctx.call<{ pages: unknown[] }>("get", { id: doc.id }).then(value => {
        const pages = value.pages.map(parsePage);
        if (!signal.aborted && entry.target.isConnected) paintPreview(entry.target as HTMLCanvasElement, pages.find(page => page.strokes.length) ?? pages[0], readPalette(root), true);
      }).catch(error => { entry.target.parentElement?.setAttribute("title", message(error)); });
    }
  }, { rootMargin: "300px" });
  function render() {
    scope.abort(); scope = new AbortController(); observer.disconnect(); waiting.clear(); grid.replaceChildren();
    const shown = items.filter(item => matches(item, search.value, filter));
    status.hidden = shown.length > 0;
    status.textContent = items.length ? "No pages match." : "No pages yet. Open a lesson and tap Draw: everything you write is kept here with its question.";
    for (const { doc, lesson } of shown) {
      const title = doc.question.text || "Free page", card = element("article", "dp-card", `<button type="button" class="dp-thumb" data-open="${doc.id}"><canvas></canvas></button>
        <div class="dp-card-body"><div class="dp-card-title"></div><small>${escape(doc.session)} · ${doc.pages.length} page${doc.pages.length > 1 ? "s" : ""} · ${when(doc.updatedAt)}</small>
        <small class="${doc.sent === "yes" ? "" : "dp-gold"}">${STATE[doc.sent]}${lesson ? "" : " · Lesson deleted"}</small></div>
        <nav><button type="button" data-open="${doc.id}">${choosing ? "Attach this page" : "Open page"}</button>${lesson && !choosing ? `<button type="button" data-lesson="${escape(doc.sessionId)}">Go to lesson</button>` : ""}</nav>`);
      card.querySelector(".dp-thumb")!.setAttribute("aria-label", `Open: ${title}`);
      ctx.ui.mountMarkdown(card.querySelector<HTMLElement>(".dp-card-title")!, { text: doc.revealed ? title : "Check your understanding" }, { signal: AbortSignal.any([signal, scope.signal]) });
      grid.append(card);
      const canvas = card.querySelector("canvas")!; waiting.set(canvas, doc); observer.observe(canvas);
    }
  }
  root.addEventListener("click", event => {
    const node = event.target instanceof Element ? event.target.closest<HTMLElement>("button") : null, { open: id, lesson, filter: next } = node?.dataset ?? {};
    if (next) { filter = next as Filter; for (const item of root.querySelectorAll("[data-filter]")) item.setAttribute("aria-pressed", String(item === node)); render(); }
    if (lesson) ctx.app.openSession(lesson);
    const item = id && items.find(item => item.doc.id === id);
    if (item) open(item.doc, item.lesson);
  }, { signal });
  search.addEventListener("input", render, { signal });
  const theme = new MutationObserver(render); theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  signal.addEventListener("abort", () => { observer.disconnect(); theme.disconnect(); scope.abort(); root.remove(); }, { once: true });
  ctx.call<{ doc: unknown; lesson: boolean }[]>("list").then(value => {
    if (signal.aborted) return;
    items = value.map(item => ({ doc: parseDoc(item.doc), lesson: item.lesson })); render();
  }).catch(error => { if (!signal.aborted) status.textContent = `Could not load your pages: ${message(error)}`; });
}
