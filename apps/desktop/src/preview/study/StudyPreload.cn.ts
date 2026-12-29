// oxlint-disable effecttsgo/global-timers -- This isolated Electron preload does not run inside an Effect runtime.
import { ipcRenderer } from "electron";

import type { StudyMessages } from "../../i18n/previewMessages.cn.ts";

import {
  STUDY_COMPOSE_CHANNEL,
  STUDY_CONFIG_CHANNEL,
  STUDY_COPY_CHANNEL,
  STUDY_REQUEST_HOST_CHANNEL,
  STUDY_RESPONSE_CHANNEL,
  STUDY_SPEAK_CHANNEL,
  type StudyAccent,
  type StudyOp,
  type StudyOutcome,
} from "./StudyProtocol.cn.ts";
import {
  composeView,
  explainView,
  isMainlyEnglish,
  MAX_COMPOSE_CHARS,
  lookupView,
  markdownBlocks,
  sentenceAround,
  splitSentence,
  type ComposeView,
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
.option { margin-top: 8px; }
.option-text { overflow-wrap: anywhere; user-select: text; }
.tone { display: inline-block; margin-right: 6px; padding: 0 5px; border-radius: 4px; font-size: 11px; background: rgba(9,105,218,.12); color: #0969da; }
button.primary { background: #0969da; color: #ffffff; }
button.primary:hover { background: #0860ca; }
.change del { color: #cf222e; }
.change ins { color: #1a7f37; text-decoration: none; }
@media (prefers-color-scheme: dark) {
  .card { color: #e6edf3; background: #1c2128; border-color: rgba(255,255,255,.14); }
  .muted, .pos, details summary { color: #8d96a0; }
  .section { border-top-color: rgba(255,255,255,.1); }
  button { background: rgba(255,255,255,.08); }
  button:hover { background: rgba(255,255,255,.16); }
  button.word { text-decoration-color: rgba(255,255,255,.4); }
  .tone { color: #4493f8; background: rgba(56,139,253,.18); }
  button.primary { background: #1f6feb; color: #ffffff; }
  .change del { color: #ff7b72; }
  .change ins { color: #3fb950; }
}`;

const ICON_PATHS = {
  speaker: "M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  close: "M18 6 6 18M6 6l12 12",
};

let enabled = false;
let messages: StudyMessages | undefined;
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

/** Where 填入 puts text back: the selected part of a field, or the whole field. */
type ComposeTarget =
  | {
      readonly kind: "field";
      readonly element: HTMLInputElement | HTMLTextAreaElement;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: "editable"; readonly element: HTMLElement; readonly range: Range | null };

interface ComposeEntry {
  readonly text: string;
  /** The X post being answered or quoted. */
  readonly context: string | undefined;
  readonly target: ComposeTarget | null;
  view: ComposeView | null;
}

let popup: {
  readonly host: HTMLElement;
  readonly card: HTMLElement;
  readonly anchor: DOMRect;
  readonly stack: Array<Entry>;
  readonly compose: ComposeEntry | null;
} | null = null;

const request = (
  op: StudyOp,
  text: string,
  extras: {
    readonly context?: string | undefined;
    readonly translation?: string | null;
    readonly note?: string;
  } = {},
) =>
  new Promise<StudyOutcome>((resolve) => {
    const id = nextRequestId++;
    pending.set(id, resolve);
    ipcRenderer.sendToHost(STUDY_REQUEST_HOST_CHANNEL, { id, op, text, ...extras });
  });

ipcRenderer.on(STUDY_CONFIG_CHANNEL, (_event, config: unknown) => {
  if (typeof config !== "object" || config === null) return;
  const { enabled: nextEnabled, messages: nextMessages } = config as {
    enabled?: unknown;
    messages?: StudyMessages;
  };
  if (nextMessages !== undefined) messages = nextMessages;
  if (typeof nextEnabled === "boolean") {
    enabled = nextEnabled;
    if (!enabled) closePopup();
  }
});

ipcRenderer.on(STUDY_COMPOSE_CHANNEL, () => {
  if (enabled) openCompose();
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

const speakButton = (text: string, accent: StudyAccent, label: string, copy: StudyMessages) => {
  const node = button(label, () => {
    ipcRenderer.send(STUDY_SPEAK_CHANNEL, { text, accent });
  });
  node.prepend(icon(ICON_PATHS.speaker));
  node.title = accent === "uk" ? copy.ukTitle : copy.usTitle;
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

function renderExplain(section: HTMLElement, entry: Entry, copy: StudyMessages) {
  section.replaceChildren(
    button(copy.explain, () => {
      const token = generation;
      section.replaceChildren(el("div", "muted", copy.explaining));
      place();
      void request("explain", entry.text, { context: entry.context }).then((outcome) => {
        if (token !== generation) return;
        const view = explainView(outcome, copy);
        if (view.type === "notice") {
          section.replaceChildren(
            renderNotice(view.notice, () => renderExplain(section, entry, copy)),
          );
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
        const { provider } = view;
        if (provider)
          box.append(
            el(
              "div",
              "muted",
              copy.generatedBy.replace("{provider}", () => provider),
            ),
          );
        section.replaceChildren(box);
        place();
      });
    }),
  );
}

function renderCard(
  card: StudyCard,
  entry: Entry,
  retry: () => void,
  copy: StudyMessages,
): Array<HTMLElement> {
  const nodes: Array<HTMLElement> = [];
  if (card.phonetics !== null) {
    const row = el("div", "row");
    if (card.phonetics.length === 0) row.append(el("span", "muted", copy.noPhonetics));
    for (const phonetic of card.phonetics) {
      const label =
        phonetic.accent === "uk" ? `${copy.uk} ` : phonetic.accent === "us" ? `${copy.us} ` : "";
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
    details.append(
      el("summary", undefined, copy.dictionaryExcerpt),
      el("div", "excerpt", card.excerpt),
    );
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
    actions.append(speakButton(card.text, "us", copy.speak, copy));
  } else {
    actions.append(
      speakButton(card.text, "uk", copy.uk, copy),
      speakButton(card.text, "us", copy.us, copy),
    );
    const add = button(copy.addToVocab, () => {
      add.disabled = true;
      add.textContent = copy.addingToVocab;
      const translationText = typeof card.translation === "string" ? card.translation : null;
      void request("vocab", card.text, { translation: translationText }).then((outcome) => {
        add.textContent = outcome.status === "ok" ? copy.addedToVocab : copy.addToVocabFailed;
        add.disabled = outcome.status === "ok";
      });
    });
    actions.append(add);
    if (card.vocabHint !== null) actions.append(el("span", "muted", card.vocabHint));
  }
  nodes.push(actions);

  const explain = el("div", "section");
  renderExplain(explain, entry, copy);
  nodes.push(explain);
  return nodes;
}

function render() {
  const copy = messages;
  if (!popup || !copy) return;
  if (popup.compose !== null) {
    renderCompose(popup.card, popup.compose, copy);
    return;
  }
  const { card, stack } = popup;
  const entry = stack.at(-1);
  if (!entry) return;
  const retry = () => void lookupInto(entry);
  const head = el("div", "head");
  if (stack.length > 1) {
    head.append(
      button(copy.backToSentence, () => {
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
  close.title = copy.close;
  close.append(icon(ICON_PATHS.close));
  head.append(title, close);
  const body =
    view.type === "card"
      ? renderCard(view.card, entry, retry, copy)
      : view.type === "notice"
        ? [renderNotice(view.notice, retry)]
        : [el("div", "row muted", copy.lookingUp)];
  card.replaceChildren(head, ...body);
  place();
}

async function lookupInto(entry: Entry) {
  const copy = messages;
  if (!copy) return;
  const token = generation;
  entry.view = { type: "hidden" };
  render();
  const view = lookupView(await request("lookup", entry.text, { context: entry.context }), copy);
  if (token !== generation) return;
  entry.view =
    view.type === "hidden"
      ? { type: "notice", notice: { text: copy.lookupRetry, retry: true } }
      : view;
  render();
}

function openWord(word: string, sentence: string) {
  if (!popup) return;
  const entry: Entry = { text: word, context: sentence, view: { type: "hidden" } };
  popup.stack.push(entry);
  void lookupInto(entry);
}

function mountPopup(anchor: DOMRect, stack: Array<Entry>, compose: ComposeEntry | null) {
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
  popup = { host, card, anchor, stack, compose };
  render();
}

export async function openLookup(text: string, context: string | undefined, anchor: DOMRect) {
  const copy = messages;
  if (!copy) return;
  closePopup();
  const entry: Entry = { text, context, view: { type: "hidden" } };
  const token = generation;
  const view = lookupView(await request("lookup", text, { context }), copy);
  if (token !== generation || view.type === "hidden") return;
  entry.view = view;
  mountPopup(anchor, [entry], null);
}

const copyText = (text: string) => ipcRenderer.send(STUDY_COPY_CHANNEL, { text });

const isTextField = (node: Element | null): node is HTMLInputElement | HTMLTextAreaElement =>
  node instanceof HTMLTextAreaElement ||
  (node instanceof HTMLInputElement && /^(?:text|search|url|tel)$/u.test(node.type));

const editableRoot = (node: Element | null): HTMLElement | null =>
  node instanceof HTMLElement && node.isContentEditable
    ? (node.closest<HTMLElement>("[contenteditable]:not([contenteditable='false'])") ?? node)
    : null;

const MAX_POST_CHARS = 1000;

/** On X, the text of the post that `editor` replies to or quotes; undefined for a new post. */
function answeredPost(editor: HTMLElement): string | undefined {
  const postText = '[data-testid="tweetText"]';
  const dialog = editor.closest('[role="dialog"]');
  // The post being answered sits right above the reply box, in the dialog or on the post's page.
  const above = [...(dialog ?? document).querySelectorAll('article[data-testid="tweet"]')].findLast(
    (post) => post.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const node = above ? above.querySelector(postText) : dialog?.querySelector(postText);
  return node?.textContent?.trim().slice(0, MAX_POST_CHARS) || undefined;
}

/** The selection first; without one, the focused field's whole text. */
function composeSource(): {
  readonly text: string;
  readonly target: ComposeTarget | null;
  readonly anchor: DOMRect;
} | null {
  const active = document.activeElement;
  if (isTextField(active)) {
    const start = active.selectionStart ?? 0;
    const end = active.selectionEnd ?? 0;
    const whole = start === end;
    return {
      text: whole ? active.value : active.value.slice(start, end),
      target: {
        kind: "field",
        element: active,
        start: whole ? 0 : start,
        end: whole ? active.value.length : end,
      },
      anchor: active.getBoundingClientRect(),
    };
  }
  const selection = window.getSelection();
  const range =
    selection && !selection.isCollapsed && selection.rangeCount > 0
      ? selection.getRangeAt(0)
      : null;
  const editable = editableRoot(active);
  if (editable !== null) {
    const inside = range !== null && editable.contains(range.commonAncestorContainer);
    return {
      text: inside ? range.toString() : editable.innerText,
      target: { kind: "editable", element: editable, range: inside ? range.cloneRange() : null },
      anchor: (inside ? range : editable).getBoundingClientRect(),
    };
  }
  return range === null
    ? null
    : { text: range.toString(), target: null, anchor: range.getBoundingClientRect() };
}

/** Restores the text the request came from and types over it; the page's editor sees a normal edit. */
function fillTarget(target: ComposeTarget, text: string): boolean {
  try {
    return typeOver(target, text);
  } catch {
    return false;
  }
}

function typeOver(target: ComposeTarget, text: string): boolean {
  if (!target.element.isConnected) return false;
  // A scroll would close the card before a failure could say to press ⌘V.
  target.element.focus({ preventScroll: true });
  if (target.kind === "field") {
    const { element } = target;
    element.setSelectionRange(target.start, Math.min(target.end, element.value.length));
  } else {
    const selection = window.getSelection();
    if (!selection) return false;
    if (target.range === null) selection.selectAllChildren(target.element);
    else {
      selection.removeAllRanges();
      selection.addRange(target.range);
    }
  }
  return document.execCommand("insertText", false, text);
}

function renderComposeResult(
  compose: ComposeEntry,
  view: Extract<ComposeView, { type: "result" }>,
  copy: StudyMessages,
) {
  const { result } = view;
  const nodes: Array<HTMLElement> = [];
  for (const [index, option] of result.options.entries()) {
    const box = el("div", "option");
    const meta = el("div", "muted");
    if (option.toneLabel) meta.append(el("span", "tone", option.toneLabel));
    if (option.note) meta.append(option.note);
    box.append(el("div", "option-text", option.text), meta);
    const actions = el("div", "actions");
    const copyButton = button(
      copy.copy,
      () => {
        copyText(option.text);
        copyButton.textContent = copy.copied;
      },
      index === 0 ? "primary" : undefined,
    );
    actions.append(copyButton);
    const target = compose.target;
    if (target !== null) {
      const fill = button(copy.insert, () => {
        if (fillTarget(target, option.text)) {
          closePopup();
          return;
        }
        copyText(option.text);
        fill.replaceWith(el("span", "muted", copy.insertFailed));
      });
      actions.append(fill);
    }
    actions.append(speakButton(option.text, "us", copy.speak, copy));
    box.append(actions);
    nodes.push(box);
  }
  if (result.changes.length > 0) {
    const section = el("div", "section");
    section.append(el("div", "muted", copy.changes));
    for (const change of result.changes) {
      const line = el("div", "row change");
      line.append(el("del", undefined, change.from), " → ", el("ins", undefined, change.to));
      if (change.why) line.append(el("div", "muted", change.why));
      section.append(line);
    }
    nodes.push(section);
  }
  if (result.expressions.length > 0) {
    const section = el("div", "section");
    section.append(el("div", "muted", copy.usefulExpressions));
    for (const expression of result.expressions) {
      const line = el("div", "actions");
      line.append(el("span", undefined, [expression.en, expression.zh].filter(Boolean).join("  ")));
      const save = button(copy.saveExpression, () => {
        save.disabled = true;
        save.textContent = copy.saving;
        void request("vocab", expression.en, {
          translation: expression.zh,
          note: expression.note,
        }).then((outcome) => {
          save.textContent = outcome.status === "ok" ? copy.saved : copy.saveFailed;
          save.disabled = outcome.status === "ok";
        });
      });
      line.append(save);
      section.append(line);
    }
    nodes.push(section);
  }
  const usedReply = compose.context !== undefined;
  if (result.provider) {
    const provider = result.provider;
    const origin = usedReply ? copy.generatedByWithReply : copy.generatedBy;
    nodes.push(
      el(
        "div",
        "row muted",
        origin.replace("{provider}", () => provider),
      ),
    );
  } else if (usedReply) {
    nodes.push(el("div", "row muted", copy.usedReply));
  }
  return nodes;
}

function renderCompose(card: HTMLElement, compose: ComposeEntry, copy: StudyMessages) {
  const view = compose.view;
  const head = el("div", "head");
  const title =
    view?.type === "result"
      ? view.result.mode === "polish"
        ? copy.polish
        : copy.toEnglish
      : copy.compose;
  const close = button("", closePopup, "icon");
  close.title = copy.close;
  close.append(icon(ICON_PATHS.close));
  head.append(el("div", "title", title), close);
  const source = el("div", "row muted", compose.text);
  const body =
    view === null
      ? [el("div", "row muted", copy.composing)]
      : view.type === "notice"
        ? [renderNotice(view.notice, () => void composeInto(compose))]
        : renderComposeResult(compose, view, copy);
  card.replaceChildren(head, source, ...body);
  place();
}

async function composeInto(compose: ComposeEntry) {
  const copy = messages;
  if (!copy) return;
  const token = generation;
  compose.view = null;
  render();
  const view = composeView(
    await request("compose", compose.text, { context: compose.context }),
    copy,
  );
  if (token !== generation) return;
  compose.view = view;
  render();
}

/** ⌥E and the AI menu: rewrite the selection or the focused field. Never sends anything. */
function openCompose() {
  const copy = messages;
  if (!copy) return;
  closePopup();
  const source = composeSource();
  const text = source?.text.trim() ?? "";
  const compose: ComposeEntry = {
    text,
    context: source?.target ? answeredPost(source.target.element) : undefined,
    target: source?.target ?? null,
    view:
      text.length === 0
        ? { type: "notice", notice: { text: copy.selectText, retry: false } }
        : text.length > MAX_COMPOSE_CHARS
          ? {
              type: "notice",
              notice: { text: copy.composeTooLong, retry: false },
            }
          : null,
  };
  const anchor = source?.anchor ?? new DOMRect(window.innerWidth / 2 - CARD_WIDTH / 2, GAP, 0, 0);
  mountPopup(anchor, [], compose);
  if (compose.view === null) void composeInto(compose);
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
    if (!event.isTrusted) return;
    if (event.key === "Escape" && popup !== null) closePopup();
    // ⌥E types a dead key on macOS, so it is only taken while study is on for this page.
    if (
      enabled &&
      event.code === "KeyE" &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      openCompose();
    }
  },
  true,
);
window.addEventListener(
  "scroll",
  (event) => {
    // A rewrite takes seconds; scrolling meanwhile must not throw the answer away.
    if (popup !== null && popup.compose === null && !insidePopup(event)) closePopup();
  },
  { capture: true, passive: true },
);
