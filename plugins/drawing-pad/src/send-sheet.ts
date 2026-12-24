import type { PluginFrontendContext, PluginSessionControl } from "learnharness-plugin-api";
import { element, escape, message } from "./dom.ts";
import { paintPreview, pictures, type Palette } from "./paint.ts";
import { blockedReason, compose, partsFor, pickText, routeFor, type Part, type Sent } from "./send.ts";
import type { Book } from "./store.ts";

/** Mirrors the lesson's own confidence stops; 50 is the resting value. */
const CAPTIONS: Record<string, string> = { "Your thinking": "My thinking", "Your answer": "My final answer", "Your thinking and answer": "My thinking and answer" };
const STOPS = [0, 30, 50, 70, 90, 100];
export function openSend(ctx: PluginFrontendContext, control: PluginSessionControl, book: Book, palette: Palette, signal: AbortSignal,
  hooks: { closed(): void; done(): void }): { dispose(): void } {
  const { doc } = book, input = control.view().input, where = routeFor(doc, input);
  if ("blocked" in where) throw new Error(where.blocked);
  const { route, followUp } = where, parts = partsFor(doc, book.pages, route), blocked = blockedReason(doc, parts, route);
  if (blocked) throw new Error(blocked);
  const scope = new AbortController(), choice = route === "answer" && doc.question.mode !== "text", quiz = route === "answer" && doc.question.kind === "quiz" && !doc.pick.dontKnow;
  const transcripts = new Map<Part["id"], string>();
  // A plugin-owned question without a thinking field has nowhere to put a transcription.
  const canTranscribe = !(input.type === "plugin-question-answer" && !input.channels.includes("thinking"));
  let handle: { dispose(): void } | undefined;
  let open = true;
  const closed = () => { if (open) { open = false; scope.abort(); hooks.closed(); } };
  const close = () => { closed(); handle?.dispose(); };
  const content = (container: HTMLElement, mount: AbortSignal) => {
    const caption = (part: Part) => part.title === "Your answer" ? "What you circled" : part.title === "Your thinking and answer" ? "Not circled: the AI will find your answer in the page"
      : part.pages.length > 1 ? `${part.pages.length} pages` : part.id === "content" ? "The whole page" : choice || route === "attach" ? "Your page" : "Everything outside the answer";
    const root = element("div", "dp-send", `<h2>${route === "attach" ? "Add this to your answer?" : followUp ? "Send this as a new message?" : "Send this to the AI?"}</h2>
      ${followUp ? `<p class="dp-dim">You already answered this question. That answer stays as it was, and this goes to the same lesson.</p>` : ""}
      <div class="dp-two">${parts.map(part => `<figure class="${part.id === "answer" ? "dp-is-answer" : ""}"><canvas></canvas><figcaption><b>${part.title}</b>${caption(part)}</figcaption></figure>`).join("")}
      ${choice ? `<figure class="dp-is-answer"><div class="dp-choice"></div><figcaption><b>Your answer</b>The option you tapped</figcaption></figure>` : ""}</div>
      ${quiz ? `<label class="dp-set"><span>How sure are you?</span><input type="range" min="0" max="5" step="1" value="2" aria-valuetext="50%"><output>50%</output></label>` : ""}
      ${route === "attach" ? `<p>This question has its own answer field in the lesson. Your page goes along as soon as you submit there.</p>` : ""}
      <div class="dp-note" hidden></div><p class="dp-error" role="alert" hidden></p>
      <div class="dp-actions"><button type="button" class="dp-text dp-outline" data-send="back">Keep writing</button><button type="button" class="dp-text dp-primary" data-send="go">${route === "attach" ? "Add it" : "Send"}</button></div>`);
    container.append(root);
    if (choice) ctx.ui.mountMarkdown(root.querySelector<HTMLElement>(".dp-choice")!, { text: pickText(doc) }, { signal: mount });
    const previews = [...root.querySelectorAll("canvas")];
    const frame = requestAnimationFrame(() => previews.forEach((canvas, i) => paintPreview(canvas, parts[i]!.pages[0], palette, false)));
    const range = root.querySelector<HTMLInputElement>("input[type=range]"), go = root.querySelector<HTMLButtonElement>("[data-send=go]")!, note = root.querySelector<HTMLElement>(".dp-note")!, error = root.querySelector<HTMLElement>(".dp-error")!;
    if (range) range.oninput = () => { const text = `${STOPS[Number(range.value)]}%`; root.querySelector("output")!.textContent = text; range.setAttribute("aria-valuetext", text); };
    const fail = (value: unknown) => { error.textContent = message(value); error.hidden = false; };
    let mode: "pictures" | "blind" | "checking" = "pictures", busy = false, picker: AbortController | undefined;
    const update = () => { go.disabled = busy || mode === "blind"; };
    const look = () => {
      picker?.abort(); error.hidden = true;
      mode = parts.length && control.acceptsImages() === false ? "blind" : "pictures"; note.hidden = mode === "pictures"; update();
      if (mode === "pictures") return;
      note.innerHTML = `<p><b>This lesson's model can't see your drawing.</b> Switch to one that can, so nothing gets lost.</p><div class="dp-row"><span class="dp-picker"></span>${canTranscribe ? `<button type="button" class="dp-text dp-outline" data-send="transcribe">I don't have one</button>` : ""}</div>`;
      picker = new AbortController();
      ctx.ui.mountModelPicker(note.querySelector<HTMLElement>(".dp-picker")!, { value: control.model(), onChange: async value => {
        try { await control.setModel(value); } catch (reason) { fail(reason); return; }
        // The page's model control re-reads the session before this answer changes.
        for (let i = 0; i < 40 && !mount.aborted && !(control.model()?.id === value.id && control.model()?.provider === value.provider); i++) await new Promise(resolve => setTimeout(resolve, 50));
        if (mount.aborted) return;
        look(); if (mode === "blind") fail("That model can't see images either.");
      } }, { signal: AbortSignal.any([mount, picker.signal]) });
    };
    const transcribe = async () => {
      busy = true; update(); error.hidden = true; note.innerHTML = `<p role="status">Reading your writing with the question and lesson as context…</p>`;
      try {
        const texts = await Promise.all(parts.map(part => ctx.call<string>("transcribe", { sessionId: doc.sessionId, session: doc.session, question: doc.question.text, context: doc.question.context,
          options: doc.question.options.map(option => option.label), title: part.title, images: part.pages.flatMap(page => pictures(page)) })));
        if (mount.aborted) return;
        mode = "checking"; parts.forEach((part, i) => transcripts.set(part.id, texts[i]!));
        note.innerHTML = `<p><b>Check the transcription.</b> It was read with the question as context. Fix anything wrong, especially parts marked [unclear].</p>${parts.map(part => `<label>${parts.length > 1 ? part.title : ""}<textarea data-part="${part.id}" aria-label="Transcription: ${part.title}">${escape(transcripts.get(part.id)!)}</textarea></label>`).join("")}`;
      } catch (reason) { if (mount.aborted) return; look(); fail(reason); }
      finally { busy = false; update(); }
    };
    const submit = async () => {
      if (busy) return;
      if (parts.length && mode === "pictures" && control.acceptsImages() === false) { look(); return; }
      busy = true; update(); error.hidden = true; go.textContent = route === "attach" ? "Adding…" : "Sending…";
      try {
        const sent: Sent[] = parts.map(part => mode === "checking" ? { part, images: [], transcript: transcripts.get(part.id)! } : { part, images: part.pages.flatMap(page => pictures(page, CAPTIONS[part.title])) });
        if (route === "attach") { attached.set(doc.sessionId, { book, ...(mode === "checking" ? { transcript: { text: sent.map(item => item.transcript).join("\n"), ink: book.pages } } : {}) }); ctx.refreshSubmissions(); }
        else {
          const ink = book.pages, { pick } = book.doc;
          await control.submit(compose(doc, route, followUp, sent, control.view().input, range ? STOPS[Number(range.value)] : undefined));
          markSent(book, ink, pick);
        }
        await book.flush();
        close(); hooks.done();
      } catch (reason) { if (!mount.aborted) fail(reason); }
      finally { busy = false; go.textContent = route === "attach" ? "Add it" : "Send"; update(); }
    };
    root.addEventListener("input", event => { const node = event.target; if (node instanceof HTMLTextAreaElement) transcripts.set(node.dataset.part as Part["id"], node.value); }, { signal: mount });
    root.addEventListener("click", event => {
      const name = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-send]")?.dataset.send : undefined;
      if (name === "back") close(); else if (name === "transcribe") void transcribe(); else if (name === "go") void submit();
    }, { signal: mount });
    look();
    return () => { cancelAnimationFrame(frame); picker?.abort(); };
  };
  handle = ctx.ui.openDialog({ title: "Send this page", content, onClose: closed }, { signal: AbortSignal.any([signal, scope.signal]) });
  return { dispose: close };
}
/** Pages waiting for a plugin-owned editor's own submit button, one per session. */
export const attached = new Map<string, { book: Book; transcript?: { text: string; ink: Book["pages"] } }>();
export const sameInk = (a: Book["pages"], b: Book["pages"]) => a.length === b.length && a.every((page, i) => page.strokes === b[i]!.strokes && page.answer === b[i]!.answer);
/** Ink added while the page was on its way is still unsent. */
export function markSent(book: Book, ink: Book["pages"], pick: Book["doc"]["pick"]): void {
  const same = sameInk(book.pages, ink) && book.doc.pick === pick;
  book.update({ sent: same ? "yes" : "edited" });
}
