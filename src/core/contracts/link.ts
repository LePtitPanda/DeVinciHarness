/** A lesson or source deleted on one device; the other still has it. */
export interface SyncQuestion { key: string; title: string; keptOn: "pc" | "tablet"; /** Given, and carried out by the next sync. */ answer?: "delete" | "keep" }
export interface SyncState { last?: number; error?: string; running: boolean; waiting: SyncQuestion[] }

/** The connection between the PC app and the tablet; GET /api/link. */
export interface LinkHostState {
	role: "pc";
	/** False when the server was not started by the desktop app. */
	available: boolean;
	on: boolean;
	error?: string;
	addresses: string[];
	/** Shown until it is used, expires, or was typed wrong too often. */
	code?: { text: string; expiresAt: number };
	tablet?: { name: string; seenAt: number };
	sync?: SyncState;
}
export interface LinkTabletState {
	role: "tablet";
	pc?: { name: string; address: string };
	/** "refused": the PC answered but does not know this tablet any more. */
	status: "unpaired" | "connected" | "unreachable" | "refused";
	/** The PC offers its Claude Code, as last heard. */
	claude?: boolean;
	sync?: SyncState;
}
/** Why Claude could not answer on the tablet; the lesson offers another model for these. */
export const PC_CLAUDE_ERROR = {
	unreachable: "Claude runs on your PC, and your PC could not be reached. It must be on, awake, and running DeVinciHarness.",
	lost: "The connection to your PC was lost while Claude was answering.",
	refused: "Your PC no longer knows this tablet. Pair it again in Settings → PC.",
	off: "Claude Code is turned off on your PC. Turn it on there in Settings → Providers.",
} as const;
export const isPcClaudeError = (message: string): boolean => Object.values<string>(PC_CLAUDE_ERROR).includes(message);
export type LinkState = LinkHostState | LinkTabletState;
