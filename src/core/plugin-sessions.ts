/** Live control of the native session page in this window. Browser-safe contracts. */
import type { PluginSessionViewContext } from "./plugin-view-context.ts";
import type { PluginSubmission } from "./plugin-submissions.ts";
import type { PluginModelValue, PluginSurfaceTarget } from "./plugin-ui.ts";

/** One mounted session page. It expires when the learner leaves that page. */
export interface PluginSessionControl {
	readonly sessionId: string;
	readonly kind: "teaching" | "practice";
	readonly surfaceTarget: PluginSurfaceTarget;
	/** Aborted when the learner leaves the page; every method throws or rejects afterwards. */
	readonly signal: AbortSignal;
	/** Read a fresh detached view, exactly as a session action receives it. */
	view(): PluginSessionViewContext;
	/** The session's selected model, or undefined while it is not known. */
	model(): PluginModelValue | undefined;
	/** Whether that model accepts images; undefined while the catalog is not known. */
	acceptsImages(): boolean | undefined;
	/** Select another model for this session only, like the page's own model control. */
	setModel(model: PluginModelValue): Promise<void>;
	/** Submit learner input to the active input owner, through the same preparation,
	 * validation and interceptors as the native controls. The type must match the
	 * current view input; plugin-owned question and problem editors submit themselves.
	 * Resolves once the host accepts it, not when the reply ends. Rejects with a
	 * readable reason when nothing was sent. */
	submit(submission: Extract<PluginSubmission, { type: "text" | "thinking" | "answer" }>): Promise<void>;
}
export interface PluginSessions {
	/** The session page now in front, if any. */
	current(): PluginSessionControl | undefined;
	/** Observe session pages coming to the front. Returns unsubscribe; expires with activation. */
	onActive(listener: (session: PluginSessionControl) => void): () => void;
}
