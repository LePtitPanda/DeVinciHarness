import { runSubagent } from "../agent/subagents/pi-run.ts";
import { birthSessionOf } from "../core/session-clusters.ts";
import { connectionBackgroundAllowed, resolveEngine } from "./chat-handler.ts";
import { stores } from "./stores.ts";

/** One background text call on the cheap slot. null when no model is set up or the call fails. */
async function askCheap(systemPrompt: string, prompt: string): Promise<string | null> {
	const engine = resolveEngine("extractor");
	if (!engine || !connectionBackgroundAllowed(engine.model.provider)) return null;
	try {
		const { text } = await runSubagent([], { role: "extractor", engine, systemPrompt, prompt, maxTurns: 1 });
		return text.trim() || null;
	} catch (error) {
		console.warn("[ai-naming]", error instanceof Error ? error.message : error);
		return null;
	}
}

/** Give a new chat a real name instead of its first prompt. Leaves it alone if the learner renamed it meanwhile. */
export async function nameChat(chatId: string, prompt: string, placeholder: string): Promise<void> {
	if (!prompt.trim()) return;
	const text = await askCheap(
		"You name study sessions. Reply with only the name: 2 to 6 words, like a course or chapter title, in the language of the message. No quotes, no trailing punctuation.",
		`First message of the session:\n${prompt.slice(0, 2000)}`,
	);
	const name = text?.split("\n")[0]!.replace(/^["'«“]+|["'»”.]+$/g, "").trim().slice(0, 80);
	if (!name || stores.chatStore.getChat(chatId)?.title !== placeholder) return;
	stores.chatStore.renameChat(chatId, name);
}

let classifying = false;
let retryAt = 0; // after a failed call, wait before paying for another

/**
 * Sort chat-born nodes into subjects: an existing course group when one fits,
 * else a new course-like topic. One chat mixing several courses splits across them.
 * Runs in the background; `onDone` re-lays the graph so the new groups show.
 */
export function kickNodeSubjects(courseLabels: ReadonlyMap<string, string>, onDone: () => void): void {
	const store = stores.graphStore;
	if (classifying || Date.now() < retryAt || !store.readNodeSubjects || !store.writeNodeSubjects) return;
	const subjects = store.readNodeSubjects();
	const seen = new Set<string>();
	const pending = store.readNodes().filter((n) => {
		if (seen.has(n.id)) return false;
		seen.add(n.id);
		const birth = birthSessionOf(n);
		return birth !== null && !birth.startsWith("src_") && subjects[n.id] === undefined;
	});
	if (pending.length === 0) return;
	classifying = true;
	void (async () => {
		try {
			for (let i = 0; i < pending.length; i += 40) {
				const batch = pending.slice(i, i + 40);
				const current = store.readNodeSubjects!();
				const groups = new Map(courseLabels);
				for (const key of Object.values(current)) if (key.startsWith("topic:")) groups.set(key, key.slice(6));
				const text = await askCheap(
					`You sort study notes into subjects. Each note must go to ONE subject: an existing one when it fits, otherwise a new subject named like a university course (e.g. "Probabilités", "Analyse de Fourier"), in the language of the notes. Reuse a new name across notes of the same subject. Reply with JSON only: {"<note id>": "<subject id>" or "new:<Course name>"}.`,
					`Existing subjects:\n${[...groups].map(([id, label]) => `${id} = ${label}`).join("\n") || "(none)"}\n\nNotes:\n${batch.map((n) => `${n.id}: ${n.name} — ${n.statement.slice(0, 160)}`).join("\n")}`,
				);
				if (text === null) { retryAt = Date.now() + 10 * 60_000; return; }
				let parsed: Record<string, unknown> = {};
				try { parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { /* unreadable reply: fall back below */ }
				const next = store.readNodeSubjects!();
				for (const node of batch) {
					const pick = parsed[node.id];
					// Anything unusable keeps the node in its chat's own group, so it is not asked again.
					next[node.id] = typeof pick !== "string" ? birthSessionOf(node)!
						: groups.has(pick) ? pick
						: pick.startsWith("new:") && pick.slice(4).trim() ? `topic:${pick.slice(4).trim().slice(0, 60)}`
						: birthSessionOf(node)!;
				}
				store.writeNodeSubjects!(next);
			}
			onDone();
		} finally {
			classifying = false;
		}
	})();
}
