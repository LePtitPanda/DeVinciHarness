import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { encodePage, parseDoc, parsePage, parseTools, validId, type Doc } from "./model.ts";
import { transcribe } from "./transcribe.ts";

/** Pages live in this plugin's data folder: pages/<document>/doc.json plus one file per sheet. */
export function activate(ctx: PluginBackendContext): () => void {
  const root = path.join(ctx.dataDirectory, "pages"), toolsFile = path.join(ctx.dataDirectory, "tools.json");
  const read = (file: string): unknown => {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  };
  const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, file); }
    finally { fs.rmSync(temporary, { force: true }); }
  };
  const input = (value: unknown): Record<string, unknown> => {
    if (ctx.signal.aborted) throw new Error("Drawing Pad is disabled.");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
    return value as Record<string, unknown>;
  };
  const documents = (): Doc[] => {
    let names: string[];
    try { names = fs.readdirSync(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    return names.filter(validId).flatMap(name => {
      // One damaged file must not hide every other page.
      try { const value = read(path.join(root, name, "doc.json")); return value === undefined ? [] : [parseDoc(value)]; }
      catch (error) { console.error(`[drawing-pad] unreadable page document ${name}`, error); return []; }
    });
  };
  const load = (doc: Doc) => ({ doc, pages: doc.pages.map(page => {
    const value = read(path.join(root, doc.id, `${page.id}.json`));
    if (value === undefined) { if (page.ink) throw new Error("A saved page is missing from disk."); return { ...page, ink: undefined, strokes: [], answer: null }; }
    return encodePage(parsePage(value));
  }) });
  ctx.handle("get-tools", () => read(toolsFile) ?? null);
  ctx.handle("set-tools", value => { write(toolsFile, parseTools(input(value))); return null; });
  ctx.handle("list", () => {
    const lessons = new Map(ctx.learning.listSessions().map(session => [session.id, session.title]));
    return documents().sort((a, b) => b.updatedAt - a.updatedAt).map(doc => ({ doc: { ...doc, session: lessons.get(doc.sessionId) || doc.session }, lesson: lessons.has(doc.sessionId) }));
  });
  ctx.handle("get", value => {
    const { id } = input(value), saved = validId(id) ? read(path.join(root, id, "doc.json")) : undefined;
    if (saved === undefined) throw new Error("This page no longer exists.");
    return load(parseDoc(saved));
  });
  /** The pages of one question, or a session's newest unsent free pages. */
  ctx.handle("find", value => {
    const { sessionId, occurrence } = input(value), wanted = occurrence as Doc["question"]["occurrence"];
    const doc = documents().filter(doc => doc.sessionId === sessionId && (wanted ? (["messageId", "contentIndex", "toolCallId", "toolName"] as const).every(key => doc.question.occurrence?.[key] === wanted[key])
      : doc.question.occurrence === null && doc.sent === "no")).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return doc ? load(doc) : null;
  });
  ctx.handle("save", value => {
    const { doc: rawDoc, pages: rawPages } = input(value), doc = parseDoc(rawDoc);
    if (!Array.isArray(rawPages)) throw new Error("Expected pages.");
    const pages = rawPages.map(parsePage);
    if (pages.some(page => !doc.pages.some(item => item.id === page.id))) throw new Error("A page does not belong to this document.");
    for (const page of pages) write(path.join(root, doc.id, `${page.id}.json`), encodePage(page));
    write(path.join(root, doc.id, "doc.json"), doc); // Last, so it never names a missing sheet.
    return null;
  });
  ctx.handle("transcribe", value => transcribe(ctx, input(value)));
  return () => {};
}
