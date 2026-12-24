"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { ChevronRightIcon, ImageIcon, XIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { flushSync } from "react-dom";
import { TypingTools, useTablet, WriteOrType } from "@/components/tablet";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { PathInput } from "@/components/path-input";
import type { PrepareThinkingSubmission, SubmittedImage } from "./plugin-submission-adapters";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
import { cn } from "@/lib/utils";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string };
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** text — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
		/** Wide workspace (layout "workspace"): the editor runs and submits itself; the field below is an optional chat. */
		workspace?: boolean;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ viewReader, problemCallId, input, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLElement>(null);
	const [nativeThinking, setNativeThinking] = useState("");
	// Photos of paper work or diagrams, sent with the thinking (native editor only).
	const [images, setImages] = useState<SubmittedImage[]>([]);
	const imagesRef = useRef(images); imagesRef.current = images;
	const fileRef = useRef<HTMLInputElement>(null);
	const addFiles = (files: Iterable<File>) => {
		for (const file of files) {
			if (!IMAGE_TYPES.has(file.type)) continue;
			const reader = new FileReader();
			reader.onload = () => {
				const data = String(reader.result).split(",")[1];
				if (data) setImages(list => list.length >= 6 ? list : [...list, { type: "image", data, mimeType: file.type }]);
			};
			reader.readAsDataURL(file);
		}
	};
	const custom = useRef(customInput); custom.current = customInput;
	const ws = !!customInput?.workspace;
	const tablet = useTablet();
	const [typeChosen, setTypeChosen] = useState(false);
	const inputRef = useRef<HTMLDivElement>(null);
	const thinking = customInput ? customInput.thinking : nativeThinking;
	// The touch layout shows no keyboard until Type is chosen; plugin editors keep their own field.
	const typing = !tablet || !!customInput || typeChosen || thinking !== "" || images.length > 0;
	const startTyping = () => { flushSync(() => { setTypeChosen(true); }); inputRef.current?.focus(); };
	const setThinking = (value: string) => { if (custom.current) custom.current.onThinkingChange(value); else setNativeThinking(value); };
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const submit = () => {
		if (compactionRunning || preparing || (customInput?.workspace && !thinkingRef.current.trim())) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!thinkingRef.current.trim() && !imagesRef.current.length && !hasPendingInput)) return;
			let capturedRevision = editRevision.current;
			let sentImages: SubmittedImage[] = [];
			prepare(() => { capturedRevision = editRevision.current; return customInput ? thinkingRef.current : thinkingRef.current.trim(); }, captured => {
				setImages(list => list.filter(image => !sentImages.includes(image)));
				if (editRevision.current === capturedRevision && (customInput ? thinkingRef.current : thinkingRef.current.trim()) === captured) { thinkingRef.current = ""; setThinking(""); }
			}, customInput ? undefined : () => (sentImages = imagesRef.current));
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
		onSubmit(text);
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit, rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				ref={element => { if (!customInput) rootRef.current = element; }}
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);
	if (!expanded && !customInput) return bar;

	/* ── the expanded form ── */
	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId} data-workspace={customInput?.workspace || undefined}>
			{!expanded && bar}
			<div hidden={!expanded}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className={cn("overflow-y-auto px-4 pt-3 pb-2", customInput?.workspace ? "max-h-[22vh]" : "max-h-[var(--dock-max-h,40vh)]")}>
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			{!typing && <WriteOrType onType={startTyping} />}
			{!typing && hasPendingInput && <div className="flex justify-end p-1.5"><Button type="button" disabled={compactionRunning || preparing} onClick={() => submit()} className="px-5">Submit thinking</Button></div>}
			<div
				hidden={!typing}
				data-testid="practice-thinking-field"
				onDragOver={customInput ? undefined : (e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
				onDrop={customInput ? undefined : (e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); addFiles(e.dataTransfer.files); }}
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					{ws ? "ASK THE AI" : "YOUR THINKING"}
				</div>
				{!customInput && images.length > 0 && (
					<div data-testid="practice-images" className="flex flex-wrap gap-2 px-2.5 pt-2">
						{images.map((image, i) => (
							<div key={i} className="group relative">
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img src={`data:${image.mimeType};base64,${image.data}`} alt={`Attached image ${i + 1}`} className="size-16 rounded-md border border-border/70 object-cover" />
								<button type="button" aria-label="Remove image" onClick={() => setImages(list => list.filter((_, j) => j !== i))}
									className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-background text-muted-foreground shadow ring-1 ring-border hover:text-foreground">
									<XIcon className="size-3" />
								</button>
							</div>
						))}
					</div>
				)}
				<PathInput
					ref={inputRef}
					onPaste={customInput ? undefined : (e) => {
						const files = [...e.clipboardData.files].filter(file => IMAGE_TYPES.has(file.type));
						if (!files.length) return;
						e.preventDefault();
						addFiles(files);
					}}
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter SENDS — the single lane (owner round 2, 2026-10-05);
						// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder={ws ? "Optional: a question or a note, sent with your code." : "Work here, think out loud."}
					className={cn(
						"field-sizing-content lh-input max-h-64 w-full", ws ? "min-h-9" : "min-h-16", "resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<span className="flex items-center gap-1 pl-1.5 text-xs text-muted-foreground">
						{!customInput && (
							<>
								<input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
									onChange={(e) => { addFiles(e.target.files ?? []); e.target.value = ""; }} />
								<button type="button" data-testid="practice-attach" title="Add a photo of your work (or paste one)"
									onClick={() => fileRef.current?.click()} className="grid size-7 place-items-center rounded-md hover:bg-muted hover:text-foreground">
									<ImageIcon className="size-4" />
								</button>
							</>
						)}
						{tablet ? <TypingTools canWrite={!customInput} /> : <span aria-hidden>{compactionRunning ? "compacting session…" : ws ? "↵ sends · ⇧↵ newline · ▶ Run in the editor sends your code to the AI" : "↵ submits · ⇧↵ newline"}</span>}
					</span>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={(customInput ? !customInput.ready || (ws && !thinking.trim()) : (!thinking.trim() && !images.length && !hasPendingInput)) || compactionRunning || preparing}
						onClick={() => submit()}
						className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
					>
						{ws ? "Send" : customInput ? "Submit" : "Submit thinking"}
					</Button>
				</div>
			</div>
			</div>
		</div>
	);
}
