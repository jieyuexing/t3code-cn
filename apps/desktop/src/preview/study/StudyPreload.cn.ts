// @effect-diagnostics globalTimers:off - This isolated Electron preload does not run inside an Effect runtime.
import { ipcRenderer } from "electron";

import {
  STUDY_CONFIG_CHANNEL,
  STUDY_REQUEST_HOST_CHANNEL,
  STUDY_RESPONSE_CHANNEL,
  STUDY_SPEAK_CHANNEL,
  type StudyAccent,
  type StudyOp,
  type StudyOutcome,
} from "./StudyProtocol.cn.ts";
import {
  explainView,
  isMainlyEnglish,
  lookupView,
  markdownBlocks,
  sentenceAround,
  splitSentence,
  type StudyCard,
  type StudyNotice,
  type StudyView,
} from "./studyLogic.cn.ts";

const CARD_WIDTH = 340;
const GAP = 8;
const STYLES = `
:host { all: initial; }
.card { position: fixed; box-sizing: border-box; width: ${CARD_WIDTH}px; max-height: min(460px, calc(100vh - 16px)); overflow: auto; pointer-events: auto;
  font: 13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; color: #1f2328; background: #ffffff;
  border: 1px solid rgba(0,0,0,.12); border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.18); padding: 10px 12px; }
.head { display: flex; align-items: center; gap: 6px; }
.title { flex: 1; min-width: 0; font-weight: 600; font-size: 15px; overflow-wrap: anywhere; }
.muted { color: #6e7781; }
.row { margin-top: 6px; }
.phonetic { margin-right: 10px; }
.sense { margin-top: 2px; }
.pos { color: #6e7781; font-style: italic; margin-right: 4px; }
.section { margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(0,0,0,.08); }
.actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; }
button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 6px;
  font: inherit; font-size: 12px; color: inherit; background: rgba(0,0,0,.06); }
button:hover { background: rgba(0,0,0,.12); }
button:disabled { cursor: default; opacity: .55; }
button.icon { padding: 3px; background: transparent; }
button.word { padding: 0 1px; border-radius: 3px; background: transparent; font-size: inherit; text-decoration: underline dotted rgba(0,0,0,.35); }
button.word:hover { background: rgba(9,105,218,.12); }
svg { width: 14px; height: 14px; }
details summary { cursor: pointer; color: #6e7781; }
.excerpt { white-space: pre-wrap; margin-top: 4px; }
.explain h4 { margin: 6px 0 2px; font-size: 13px; }
.explain p, .explain li { margin: 2px 0; }
.explain ul { margin: 2px 0; padding-left: 18px; }
@media (prefers-color-scheme: dark) {
  .card { color: #e6edf3; background: #1c2128; border-color: rgba(255,255,255,.14); }
  .muted, .pos, details summary { color: #8d96a0; }
  .section { border-top-color: rgba(255,255,255,.1); }
  button { background: rgba(255,255,255,.08); }
  button:hover { background: rgba(255,255,255,.16); }
  button.word { text-decoration-color: rgba(255,255,255,.4); }
}`;

const ICON_PATHS = {
  speaker: "M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  close: "M18 6 6 18M6 6l12 12",
};

let enabled = false;
/** Esc and scroll keep the selection, so only a selection changed since the last read may pop again. */
let selectionChanged = false;
let nextRequestId = 1;
let generation = 0;
const pending = new Map<number, (outcome: StudyOutcome) => void>();

interface Entry {
  readonly text: string;
  readonly context: string | undefined;
  view: StudyView;
}

let popup: {
  readonly host: HTMLElement;
  readonly card: HTMLElement;
  readonly anchor: DOMRect;
  readonly stack: Array<Entry>;
} | null = null;

const request = (
  op: StudyOp,
  text: string,
  extras: { readonly context?: string | undefined; readonly translation?: string | null } = {},
) =>
  new Promise<StudyOutcome>((resolve) => {
    const id = nextRequestId++;
    pending.set(id, resolve);
    ipcRenderer.sendToHost(STUDY_REQUEST_HOST_CHANNEL, { id, op, text, ...extras });
  });

ipcRenderer.on(STUDY_CONFIG_CHANNEL, (_event, config: unknown) => {
  enabled =
    typeof config === "object" &&
    config !== null &&
    (config as { enabled?: unknown }).enabled === true;
  if (!enabled) closePopup();
});

ipcRenderer.on(STUDY_RESPONSE_CHANNEL, (_event, response: unknown) => {
  if (typeof response !== "object" || response === null) return;
  const { id, outcome } = response as { id?: unknown; outcome?: unknown };
  if (typeof id !== "number" || typeof outcome !== "object" || outcome === null) return;
  const resolve = pending.get(id);
  pending.delete(id);
  resolve?.(outcome as StudyOutcome);
});

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const icon = (path: string) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", path);
  svg.append(line);
  return svg;
};

const button = (label: string, onClick: () => void, className?: string) => {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return node;
};

const speakButton = (text: string, accent: StudyAccent, label: string) => {
  const node = button(label, () => {
    ipcRenderer.send(STUDY_SPEAK_CHANNEL, { text, accent });
  });
  node.prepend(icon(ICON_PATHS.speaker));
  node.title = accent === "uk" ? "英式发音" : "美式发音";
  return node;
};

function closePopup() {
  generation += 1;
  if (popup === null) return;
  popup.host.remove();
  popup = null;
  ipcRenderer.send(STUDY_SPEAK_CHANNEL, { stop: true });
}

function place() {
  if (!popup) return;
  const { card, anchor } = popup;
  const height = card.offsetHeight;
  const below = anchor.bottom + GAP;
  const top =
    below + height <= window.innerHeight - GAP ? below : Math.max(GAP, anchor.top - GAP - height);
  const left = Math.min(
    Math.max(GAP, anchor.left),
    Math.max(GAP, window.innerWidth - CARD_WIDTH - GAP),
  );
  card.style.top = `${top}px`;
  card.style.left = `${left}px`;
}

function renderNotice(notice: StudyNotice, retry: () => void) {
  return notice.retry ? button(notice.text, retry) : el("div", "muted", notice.text);
}

function renderExplain(section: HTMLElement, entry: Entry) {
  section.replaceChildren(
    button("讲解", () => {
      const token = generation;
      section.replaceChildren(el("div", "muted", "讲解生成中…"));
      place();
      void request("explain", entry.text, { context: entry.context }).then((outcome) => {
        if (token !== generation) return;
        const view = explainView(outcome);
        if (view.type === "notice") {
          section.replaceChildren(renderNotice(view.notice, () => renderExplain(section, entry)));
          place();
          return;
        }
        const box = el("div", "explain");
        let list: HTMLUListElement | null = null;
        for (const block of markdownBlocks(view.markdown)) {
          const node =
            block.type === "heading" ? el("h4") : block.type === "item" ? el("li") : el("p");
          for (const run of block.runs)
            node.append(run.bold ? el("strong", undefined, run.text) : run.text);
          if (block.type === "item") {
            list ??= box.appendChild(el("ul"));
            list.append(node);
          } else {
            list = null;
            box.append(node);
          }
        }
        if (view.provider) box.append(el("div", "muted", `由 ${view.provider} 生成`));
        section.replaceChildren(box);
        place();
      });
    }),
  );
}

function renderCard(card: StudyCard, entry: Entry, retry: () => void): Array<HTMLElement> {
  const nodes: Array<HTMLElement> = [];
  if (card.phonetics !== null) {
    const row = el("div", "row");
    if (card.phonetics.length === 0) row.append(el("span", "muted", "暂无音标"));
    for (const phonetic of card.phonetics) {
      const label = phonetic.accent === "uk" ? "英 " : phonetic.accent === "us" ? "美 " : "";
      row.append(el("span", "phonetic", `${label}/${phonetic.ipa}/`));
    }
    nodes.push(row);
  }
  if (card.senses.length > 0) {
    const senses = el("div", "row");
    for (const sense of card.senses) {
      const line = el("div", "sense");
      if (sense.pos) line.append(el("span", "pos", sense.pos));
      line.append([sense.zh, sense.en].filter(Boolean).join("；"));
      senses.append(line);
    }
    nodes.push(senses);
  } else if (card.excerpt !== null) {
    const details = el("details", "row");
    details.append(el("summary", undefined, "词典原文"), el("div", "excerpt", card.excerpt));
    details.addEventListener("toggle", place);
    nodes.push(details);
  }
  const translation = el("div", "row");
  translation.append(
    typeof card.translation === "string" ? card.translation : renderNotice(card.translation, retry),
  );
  nodes.push(translation);

  const actions = el("div", "actions");
  if (card.kind === "sentence") {
    actions.append(speakButton(card.text, "us", "朗读"));
  } else {
    actions.append(speakButton(card.text, "uk", "英"), speakButton(card.text, "us", "美"));
    const add = button("加入生词本", () => {
      add.disabled = true;
      add.textContent = "加入中…";
      const translationText = typeof card.translation === "string" ? card.translation : null;
      void request("vocab", card.text, { translation: translationText }).then((outcome) => {
        add.textContent = outcome.status === "ok" ? "已加入生词本" : "加入失败";
        add.disabled = outcome.status === "ok";
      });
    });
    actions.append(add);
    if (card.vocabHint !== null) actions.append(el("span", "muted", card.vocabHint));
  }
  nodes.push(actions);

  const explain = el("div", "section");
  renderExplain(explain, entry);
  nodes.push(explain);
  return nodes;
}

function render() {
  if (!popup) return;
  const { card, stack } = popup;
  const entry = stack.at(-1);
  if (!entry) return;
  const retry = () => void lookupInto(entry);
  const head = el("div", "head");
  if (stack.length > 1) {
    head.append(
      button("‹ 返回句子", () => {
        stack.pop();
        render();
      }),
    );
  }
  const view = entry.view;
  const title = el("div", "title");
  if (view.type === "card" && view.card.kind === "sentence") {
    for (const piece of splitSentence(view.card.text)) {
      title.append(
        piece.word
          ? button(piece.text, () => openWord(piece.text, view.card.text), "word")
          : piece.text,
      );
    }
  } else {
    title.textContent = entry.text;
  }
  const close = button("", closePopup, "icon");
  close.title = "关闭（Esc）";
  close.append(icon(ICON_PATHS.close));
  head.append(title, close);
  const body =
    view.type === "card"
      ? renderCard(view.card, entry, retry)
      : view.type === "notice"
        ? [renderNotice(view.notice, retry)]
        : [el("div", "row muted", "查询中…")];
  card.replaceChildren(head, ...body);
  place();
}

async function lookupInto(entry: Entry) {
  const token = generation;
  entry.view = { type: "hidden" };
  render();
  const view = lookupView(await request("lookup", entry.text, { context: entry.context }));
  if (token !== generation) return;
  entry.view =
    view.type === "hidden"
      ? { type: "notice", notice: { text: "查询失败，点此重试", retry: true } }
      : view;
  render();
}

function openWord(word: string, sentence: string) {
  if (!popup) return;
  const entry: Entry = { text: word, context: sentence, view: { type: "hidden" } };
  popup.stack.push(entry);
  void lookupInto(entry);
}

export async function openLookup(text: string, context: string | undefined, anchor: DOMRect) {
  closePopup();
  const entry: Entry = { text, context, view: { type: "hidden" } };
  const token = generation;
  const view = lookupView(await request("lookup", text, { context }));
  if (token !== generation || view.type === "hidden") return;
  entry.view = view;
  const host = el("div");
  host.setAttribute("data-t3code-cn-study", "");
  host.popover = "manual";
  host.style.cssText =
    "position:fixed;inset:0;width:auto;height:auto;margin:0;border:0;padding:0;overflow:visible;background:transparent;pointer-events:none;z-index:2147483647";
  const shadow = host.attachShadow({ mode: "closed" });
  // Constructed sheets are exempt from the page's CSP style-src; <style> elements are not.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLES);
  shadow.adoptedStyleSheets = [sheet];
  const card = el("div", "card");
  shadow.append(card);
  document.documentElement.append(host);
  host.showPopover();
  popup = { host, card, anchor, stack: [entry] };
  render();
}

function readSelection() {
  const selection = window.getSelection();
  if (!selectionChanged) return;
  selectionChanged = false;
  if (!enabled || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const text = selection.toString().trim();
  if (!isMainlyEnglish(text) || (popup !== null && popup.stack[0]?.text === text)) return;
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const element = container instanceof Element ? container : container.parentElement;
  if (
    !element ||
    element.closest("input, textarea, [contenteditable]:not([contenteditable='false'])") ||
    document.documentElement.hasAttribute("data-t3code-annotation-tool")
  ) {
    return;
  }
  const block =
    element.closest("p, li, blockquote, td, th, dd, h1, h2, h3, h4, h5, h6, article, div") ??
    element;
  void openLookup(
    text,
    sentenceAround(block.textContent ?? "", text),
    range.getBoundingClientRect(),
  );
}

const insidePopup = (event: Event) => popup !== null && event.composedPath().includes(popup.host);

const onSelectionEnd = (event: MouseEvent | KeyboardEvent) => {
  if (!event.isTrusted || !enabled || insidePopup(event)) return;
  if (event instanceof MouseEvent && event.button !== 0) return;
  if (event instanceof KeyboardEvent && !event.shiftKey && event.key !== "Shift") return;
  setTimeout(readSelection, 0);
};

document.addEventListener("selectionchange", () => {
  selectionChanged = true;
});
window.addEventListener("mouseup", onSelectionEnd, true);
window.addEventListener("keyup", onSelectionEnd, true);
window.addEventListener(
  "pointerdown",
  (event) => {
    if (event.isTrusted && popup !== null && !insidePopup(event)) closePopup();
  },
  true,
);
window.addEventListener(
  "keydown",
  (event) => {
    if (event.isTrusted && event.key === "Escape" && popup !== null) closePopup();
  },
  true,
);
window.addEventListener(
  "scroll",
  (event) => {
    if (popup !== null && !insidePopup(event)) closePopup();
  },
  { capture: true, passive: true },
);
