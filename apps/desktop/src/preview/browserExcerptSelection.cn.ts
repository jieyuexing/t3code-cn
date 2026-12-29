import { BROWSER_EXCERPT_MAX_TEXT } from "@t3tools/contracts/browserExcerpts.cn";

// 仅在浏览器顶层页面的隔离环境运行，不读取表单值或整页正文。
function readSelectedText(maxLength: number) {
  const protectedElement = "input, textarea, select, [contenteditable], [role='textbox']";
  const active = document.activeElement;
  if (
    active?.closest(protectedElement) ||
    active?.shadowRoot?.activeElement ||
    document.querySelector('input[type="password" i]')
  ) {
    return { kind: "protected_selection" };
  }
  if (active?.matches("iframe, frame")) return { kind: "no_selection" };
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return { kind: "no_selection" };
  }
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
  if (
    !(element instanceof Element) ||
    element.getRootNode() !== document ||
    element.closest(protectedElement) ||
    Array.from(element.querySelectorAll(protectedElement)).some((field) =>
      range.intersectsNode(field),
    )
  ) {
    return { kind: "protected_selection" };
  }
  const text = selection.toString().trim();
  if (!text) return { kind: "no_selection" };
  if (text.length > maxLength) return { kind: "too_large" };
  const point = (node: Node, offset: number) => {
    const path = [offset];
    for (let child = node; child.parentNode; child = child.parentNode) {
      const parent = child.parentNode;
      path.push(Array.prototype.indexOf.call(parent.childNodes, child));
      if (path.length > 128) return null;
    }
    return path;
  };
  const start = point(range.startContainer, range.startOffset);
  const end = point(range.endContainer, range.endOffset);
  if (!start || !end) return { kind: "too_large" };
  const position = JSON.stringify([performance.timeOrigin, start, end]);
  return { kind: "selection", url: location.href, text, position };
}

export const BROWSER_EXCERPT_SELECTION_SCRIPT = `(${readSelectedText.toString()})(${BROWSER_EXCERPT_MAX_TEXT})`;
