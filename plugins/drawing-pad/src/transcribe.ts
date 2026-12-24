import type { PluginBackendContext } from "learnharness-plugin-api";

const SYSTEM = [
  "You read a student's handwriting for a tutor who cannot see images.",
  "You get the question the student is working on and the recent lesson, so you can recognise the symbols, names and words they are likely to use.",
  "Write down exactly what the student wrote, line by line and in order: words as written, math as LaTeX inside $...$, and each diagram or graph described precisely.",
  "Where you cannot read something, write [unclear], or [unclear: your best guess]. Never fill a gap silently.",
  "The student may be wrong. Never correct, complete, solve or comment, even when the question suggests another result.",
  "Reply with the transcription only.",
].join("\n");
type Image = { type: "image"; mimeType: string; data: string };
const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";

/** Recent visible lesson prose only: tool calls can hold answer keys. */
export function lessonText(messages: readonly unknown[]): string {
  const found: string[] = [];
  let left = 3000;
  for (const value of [...messages].reverse()) {
    const message = value as { role?: unknown; content?: unknown };
    if (message.role !== "assistant" && message.role !== "user") continue;
    const body = (typeof message.content === "string" ? message.content : Array.isArray(message.content)
      ? message.content.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "").trim();
    if (!body) continue;
    found.unshift(`${message.role === "user" ? "Student" : "Tutor"}: ${body.slice(-left)}`);
    if ((left -= body.length) <= 0) break;
  }
  return found.join("\n\n");
}
export async function transcribe(ctx: PluginBackendContext, input: Record<string, unknown>): Promise<string> {
  const images = input.images as Image[];
  if (typeof input.sessionId !== "string" || !Array.isArray(images) || !images.length ||
    images.some(image => image?.type !== "image" || image.mimeType !== "image/png" || typeof image.data !== "string")) throw new Error("Expected a session and its page pictures.");
  const catalog = await ctx.inference.catalog(), slot = catalog.slots.vision;
  if (!slot) throw new Error("No model is set for reading images. Choose a Vision model in Settings, or switch this lesson to a model that sees images.");
  if (!catalog.models.some(model => model.provider === slot.model.provider && model.id === slot.model.id && model.input.includes("image")))
    throw new Error("Your Vision model cannot read images right now. Choose another one in Settings.");
  const session = ctx.learning.getSession(input.sessionId);
  const options = Array.isArray(input.options) ? input.options.map(option => `- ${text(option, 500)}`).join("\n") : "";
  const parts = [["Lesson", text(input.session, 300)], ["Recent lesson", session ? lessonText(session.messages) : ""], ["Question", text(input.question, 6000)],
    ["Question details", text(input.context, 3000)], ["Options", options], ["What the pictures show", text(input.title, 100)]].filter(([, value]) => value).map(([name, value]) => `${name}:\n${value}`);
  const reply = await ctx.inference.complete({ model: { provider: slot.model.provider, id: slot.model.id, ...(slot.thinkingLevel ? { thinkingLevel: slot.thinkingLevel } : {}) }, purpose: "user", signal: ctx.signal,
    context: { systemPrompt: SYSTEM, messages: [{ role: "user", timestamp: Date.now(), content: [{ type: "text", text: parts.join("\n\n") }, ...images] }] } });
  const result = reply.content.flatMap(part => part.type === "text" ? [part.text] : []).join("").trim();
  if (reply.stopReason === "error" || reply.stopReason === "aborted" || !result) throw new Error(reply.errorMessage || "The Vision model did not return a transcription.");
  return result;
}
