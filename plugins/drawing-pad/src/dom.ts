export const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", html = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.className = className; node.innerHTML = html; return node;
}
export const button = (action: string, label: string, icon: string, className = "dp-icon") =>
  `<button type="button" class="${className}" data-act="${action}" aria-label="${escape(label)}" title="${escape(label)}">${icon}</button>`;
export const message = (error: unknown) => error instanceof Error ? error.message : String(error);
