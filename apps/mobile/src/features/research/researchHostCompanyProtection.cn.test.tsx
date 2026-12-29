// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the point is what the real child thread sheet renders and which press reaches which handler; only native modules and its data atoms are stood in.
// fork: 子会话弹窗里的公司资料保护盾牌与读屏操作。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const spies = vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return {
    alert: vi.fn(),
    link: vi.fn(),
    atoms: new Map<unknown, unknown>(),
    actions: new Map<string, (name: string) => void>(),
  };
});

type PressableProps = {
  readonly children?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly accessibilityActions?: ReadonlyArray<{ readonly name: string }>;
  readonly onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  readonly onPress?: () => void;
};

vi.mock("react-native", () => ({
  // React Native gives a touch to the innermost pressable alone, so a press never bubbles.
  Pressable: (props: PressableProps) => {
    const { accessibilityLabel: label = "", onAccessibilityAction } = props;
    if (onAccessibilityAction) {
      spies.actions.set(label, (actionName) =>
        onAccessibilityAction({ nativeEvent: { actionName } }),
      );
    }
    return (
      <div
        role="button"
        aria-label={label}
        data-actions={props.accessibilityActions?.map((action) => action.name).join(" ")}
        onClick={(event) => {
          event.stopPropagation();
          props.onPress?.();
        }}
      >
        {props.children}
      </div>
    );
  },
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => spies.atoms.get(atom) ?? null,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: spies.alert }));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SearchField", () => ({ SearchField: () => null }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Toast", () => ({ Toast: () => null }));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { set: vi.fn(), get: () => null },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellsAtom: "all", navigationThreadShellsAtom: "listed" },
}));
vi.mock("./mobileResearch.cn", () => ({
  dismissResearchNotice: vi.fn(),
  researchActions: { link: spies.link },
  researchNoticeAtom: "notice",
  researchRequestAtom: "request",
}));

import { companyProtectionAccessibility } from "../threads/CompanyProtection.cn";
import { ResearchHost } from "./ResearchHost.cn";

const PROTECTED = "Company data protection is on";
const DETAIL = "Dispatching this thread to models and devices is restricted.";
const LONG_TITLE = "A very long protected thread title that has to wrap onto a second line ".repeat(
  3,
);

const environmentId = EnvironmentId.make("env-1");
const [sample] = previewThreads({
  environmentId,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-29T12:00:00.000Z"),
  random: null,
});

function thread(title: string, tags: ReadonlyArray<string>) {
  const base = sample!.thread;
  return {
    ...base,
    id: title,
    title,
    lineage: { ...base.lineage, parentThreadId: null },
    source: { ...base.source, tags },
  } as unknown as EnvironmentThreadShell;
}

function renderSheet() {
  const threads = [thread("main", []), thread(LONG_TITLE, ["ETECH"]), thread("ordinary", [])];
  spies.atoms.set("request", { kind: "add", threadRef: { environmentId, threadId: "main" } });
  spies.atoms.set("all", threads);
  spies.atoms.set("listed", threads);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ResearchHost />));
  const rows = () =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="button"]')).filter(
      (element) => element.getAttribute("aria-label") !== PROTECTED,
    );
  return {
    container,
    row: (title: string) =>
      rows().find((element) => element.getAttribute("aria-label")!.startsWith(title))!,
    shields: () =>
      Array.from(container.querySelectorAll<HTMLElement>(`[aria-label="${PROTECTED}"]`)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

beforeEach(() => {
  spies.alert.mockClear();
  spies.link.mockClear();
  spies.actions.clear();
});

describe("child thread sheet company protection", () => {
  it("marks only the protected candidate, right after its title", () => {
    using view = renderSheet();
    expect(view.shields()).toHaveLength(1);
    const protectedRow = view.row(LONG_TITLE);
    const shield = view.shields()[0]!;
    expect(protectedRow.contains(shield)).toBe(true);
    // The title is the one that shrinks, and the shield is its next sibling in the same row.
    const title = shield.parentElement!.previousElementSibling!;
    expect([title.className, title.textContent]).toEqual(["shrink", LONG_TITLE]);
    expect(protectedRow.getAttribute("aria-label")).toBe(`${LONG_TITLE}, ${PROTECTED}`);
    expect(view.row("ordinary").getAttribute("aria-label")).toBe("ordinary");
    expect(view.row("ordinary").dataset.actions).toBeUndefined();
  });

  it("explains from the shield without choosing the thread", () => {
    using view = renderSheet();
    act(() => view.shields()[0]!.click());
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(PROTECTED, DETAIL);
    const checked = () => view.row(LONG_TITLE).querySelector('[data-symbol="checkmark"]');
    expect(checked()).toBeNull();
    // The row's own press does check it, so the shield's press never reached the row.
    act(() => view.row(LONG_TITLE).click());
    expect(checked()).not.toBeNull();
  });

  it("offers the note to a screen reader, which reads the row as one element", () => {
    using _view = renderSheet();
    act(() => spies.actions.get(`${LONG_TITLE}, ${PROTECTED}`)!("companyProtection"));
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(PROTECTED, DETAIL);
  });
});

describe("protection action beside a row's own actions", () => {
  it("keeps the row's actions, as the archive row's swipe actions need", () => {
    const swipe = vi.fn();
    const row = {
      accessibilityActions: [{ name: "delete" }],
      onAccessibilityAction: swipe,
    };
    const merged = companyProtectionAccessibility({ title: PROTECTED, detail: DETAIL }, row)!;
    expect(merged.accessibilityActions.map((action) => action.name)).toEqual([
      "delete",
      "companyProtection",
    ]);
    merged.onAccessibilityAction({ nativeEvent: { actionName: "delete" } } as never);
    expect(swipe).toHaveBeenCalledOnce();
    expect(spies.alert).not.toHaveBeenCalled();
    merged.onAccessibilityAction({ nativeEvent: { actionName: "companyProtection" } } as never);
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(PROTECTED, DETAIL);
    expect(swipe).toHaveBeenCalledOnce();
    expect(companyProtectionAccessibility(null, row)).toBe(row);
  });
});
