import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { holdText, LazyBlock, LazyRootContext, loadText } from "../components/lazy-block.tsx";

const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
let selected: Element | null = null;
Object.assign(window, { getSelection: () => ({ isCollapsed: !selected, containsNode: (node: Element) => node === selected }) });
const watchers = new Map<Element, (near: boolean, height?: number) => void>();
class FakeObserver {
	private target?: Element;
	constructor(private readonly callback: (entries: unknown[]) => void) {}
	observe(target: Element) { this.target = target; watchers.set(target, (isIntersecting, height = 0) => this.callback([{ isIntersecting, boundingClientRect: { height } }])); }
	disconnect() { watchers.delete(this.target!); }
}
Object.assign(globalThis, { window, document, Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event, IntersectionObserver: FakeObserver });

it("a far block loses its text but not its anchor or height, and gets it back near the screen, on request, or for search", async () => {
	const { createRoot } = await import("react-dom/client");
	const host = document.querySelector("#root") as unknown as HTMLElement, root = createRoot(host);
	await act(async () => { root.render(
		<LazyRootContext value={host}>
			<LazyBlock id="old" initial={false} estimate={800}><p>old words</p></LazyBlock>
			<LazyBlock id="new" initial estimate={800}><p>new words</p></LazyBlock>
		</LazyRootContext>); });
	const block = (id: string) => document.getElementById(id) as unknown as HTMLElement;
	const see = (id: string, near: boolean, height?: number) => act(async () => { watchers.get(block(id))!(near, height); });
	assert.equal(block("old").textContent, ""); assert.match(block("old").getAttribute("style") ?? "", /height/); assert.equal(block("new").textContent, "new words");

	await see("old", true); assert.equal(block("old").textContent, "old words"); assert.doesNotMatch(block("old").getAttribute("style") ?? "", /height:\s*\d/);
	await see("old", false, 432); assert.equal(block("old").textContent, ""); assert.match(block("old").getAttribute("style") ?? "", /432px/);

	await act(async () => { loadText(block("old")); }); assert.equal(block("old").textContent, "old words");

	const release = holdText(host); await see("old", false, 432); assert.equal(block("old").textContent, "old words");
	release(); await see("old", false, 432); assert.equal(block("old").textContent, "");

	await see("old", true); selected = block("old"); await see("old", false, 432); assert.equal(block("old").textContent, "old words"); selected = null;

	await act(async () => { block("new").querySelector("p")!.dispatchEvent(new window.Event("click", { bubbles: true })); });
	await see("new", false, 100); assert.equal(block("new").textContent, "new words", "what the learner opened stays open");
	await act(async () => { root.unmount(); });
});
