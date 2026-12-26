"use client";

import { createContext, startTransition, useCallback, useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";

/**
 * A long lesson keeps only the text near the screen on the page. Far blocks are
 * emptied and hold their height; their outer element, with its anchor and message
 * id, always stays. Code that needs the text of a far block calls loadText first.
 */
export const LazyRootContext = createContext<HTMLElement | null>(null);

const LOAD = "lh-load-text", HOLD = "data-lazy-hold", BLOCK = "data-lazy-block";

const farBlocks = (scope: Element) => [...(scope.matches(`[${BLOCK}="far"]`) ? [scope] : []), ...scope.querySelectorAll(`[${BLOCK}="far"]`)];
/** Put the text of every block in `scope` (itself included) on the page, now. */
export function loadText(scope: Element): void {
	const far = farBlocks(scope);
	if (far.length) flushSync(() => far.forEach((block) => block.dispatchEvent(new Event(LOAD))));
}
/** Load everything in `scope` and keep it until the returned release. For effects, so without waiting for it. */
export function holdText(scope: Element): () => void {
	scope.setAttribute(HOLD, "");
	farBlocks(scope).forEach((block) => block.dispatchEvent(new Event(LOAD)));
	return () => scope.removeAttribute(HOLD);
}

/** `initial`: on the page from the first render; `estimate`: text length, for the height before a block was ever shown. */
export function LazyBlock({ initial, estimate, children, ...props }: ComponentProps<"div"> & { initial: boolean; estimate: number }) {
	const root = useContext(LazyRootContext);
	const ref = useRef<HTMLDivElement>(null);
	const [shown, setShown] = useState(initial);
	const [height, setHeight] = useState(() => 60 + Math.ceil(estimate / 80) * 28);
	// Something opened inside (an explanation, a diagram) would close again.
	const used = useRef(false);
	const markUsed = useCallback(() => { used.current = true; }, []);
	useEffect(() => {
		const block = ref.current!;
		const load = () => setShown(true);
		block.addEventListener(LOAD, load);
		if (typeof IntersectionObserver === "undefined") { setShown(true); return () => block.removeEventListener(LOAD, load); }
		if (!root) return () => block.removeEventListener(LOAD, load);
		const observer = new IntersectionObserver((entries) => {
			const entry = entries.at(-1)!;
			// A transition, so several heavy blocks arriving together leave the scrolling its frames.
			if (entry.isIntersecting) { startTransition(() => setShown(true)); return; }
			const selection = window.getSelection();
			if (used.current || block.closest(`[${HOLD}]`) || (selection && !selection.isCollapsed && selection.containsNode(block, true))) return;
			if (entry.boundingClientRect.height > 0) setHeight(entry.boundingClientRect.height);
			setShown(false);
		// Three screens ahead: a block that grows while on screen would move the page.
		}, { root, rootMargin: "300% 0px" });
		observer.observe(block);
		return () => { observer.disconnect(); block.removeEventListener(LOAD, load); };
	}, [root]);
	return (
		<div {...props} ref={ref} data-lazy-block={shown ? "shown" : "far"} onClickCapture={markUsed} style={shown ? undefined : { height }}>
			{shown ? children : null}
		</div>
	);
}
