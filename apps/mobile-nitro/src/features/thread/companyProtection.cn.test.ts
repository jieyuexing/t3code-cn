// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the marker rule runs for real; only the native view modules the component file imports are stood in.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { createElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const spies = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useContext: () => false,
}));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("nitro-ui-renderer", () => ({ View: "View", Text: "Text" }));
vi.mock("../../ui/theme.ts", () => ({ useTheme: () => ({}) }));
vi.mock("../../ui/typography.ts", () => ({
  rem: (value: number) => value,
  useTextRoles: () => () => 17,
}));
vi.mock("../../ui/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../ui/Pressable.tsx", () => ({ Pressable: "Pressable" }));
vi.mock("../../ui/uikit.ts", () => ({ alert: spies.alert }));
vi.mock("../../i18n/messages.ts", () => ({ useMessages: vi.fn() }));

import { GroupedRow } from "../../ui/Grouped.tsx";
import {
  CompanyProtectedTitle,
  CompanyProtectionBadge,
  companyProtectionNote,
} from "./CompanyProtection.cn.tsx";

const resolve = ((message: unknown) => message) as Parameters<typeof companyProtectionNote>[1];
const thread = (tags: ReadonlyArray<string> | undefined, group?: string) =>
  ({
    source: { tags, group: group === undefined ? null : { id: group, name: group } },
  }) as unknown as EnvironmentThreadShell;

const NOTE = {
  title: "Company data protection is on",
  detail: "Dispatching this thread to models and devices is restricted.",
};

describe("company protection shield", () => {
  it.each([
    [["cn:company"]],
    [["ETECH"]],
    [[" eTech "]],
    [["cn:auto:etech"]],
    [["cn:auto-visible:etech"]],
    [["ETECH", "cn:auto:etech", "cn:company", "紧急"]],
  ])("marks %j", (tags) => {
    expect(companyProtectionNote(thread(tags), resolve)).toEqual(NOTE);
  });

  it.each([[undefined], [[]], [["紧急"]], [["cn:untag:etech"]], [["cn:research:abc"]]])(
    "leaves %j unmarked",
    (tags) => {
      expect(companyProtectionNote(thread(tags), resolve)).toBeNull();
    },
  );

  it("follows the stored marker, not the group", () => {
    expect(companyProtectionNote(thread(["cn:company"], "开源"), resolve)).toEqual(NOTE);
    expect(companyProtectionNote(thread([], "ETECH"), resolve)).toBeNull();
  });

  it("adds no wrapper to an ordinary title", () => {
    const title = "title";
    expect(
      CompanyProtectedTitle({ note: null, color: "gray", lineHeight: 23, children: title }),
    ).toBe(title);
  });

  it("explains the protection from the shield's own press", () => {
    const badge = CompanyProtectionBadge({ note: NOTE, color: "gray" }) as ReactElement<{
      onPress: () => void;
      accessibilityTitle: string;
    }>;
    expect(badge.props.accessibilityTitle).toBe(NOTE.title);
    badge.props.onPress();
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(NOTE.title, NOTE.detail);
  });
});

type Element = ReactElement<Record<string, unknown> & { readonly children?: unknown }>;

/** Each element with the children drawn around it, so siblings can be checked. */
function elements(node: unknown, siblings: Element[] = []): { el: Element; siblings: Element[] }[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, siblings));
  if (node === null || typeof node !== "object" || !("props" in node)) return [];
  const el = node as Element;
  const children = [el.props.children].flat().filter(Boolean) as Element[];
  return [{ el, siblings }, ...elements(el.props.children, children)];
}

describe("archive row shield", () => {
  const title = "A very long protected thread title ".repeat(4);
  const render = (props: Record<string, unknown>) =>
    elements(
      (GroupedRow as unknown as { type: (input: object) => unknown }).type({ title, ...props }),
    );
  const onRow = vi.fn();
  const badge = createElement(CompanyProtectionBadge, { note: NOTE, color: "gray" });

  it.each([[undefined], ["project · main"]])(
    "stays right after a long title that truncates (subtitle %j)",
    (subtitle) => {
      const tree = render({ titleAccessory: badge, subtitle, detail: "3d", onPress: onRow });
      const shield = tree.find(({ el }) => el.type === CompanyProtectionBadge)!;
      const [shrinking, accessory] = shield.siblings;
      expect(accessory).toBe(shield.el);
      expect(shrinking!.props.layout).toEqual({ flexShrink: 1 });
      const text = shrinking!.props.children as Element;
      expect([text.props.children, text.props.numberOfLines]).toEqual([title, 1]);
      const line = tree.find(({ el }) => [el.props.children].flat().includes(shield.el))!;
      expect(line.el.props.layout).toMatchObject({ flexDirection: "row" });
    },
  );

  it("opens the note from the shield's own press, not the row's", () => {
    spies.alert.mockClear();
    const pressable = CompanyProtectionBadge({ note: NOTE, color: "gray" }) as Element;
    (pressable.props.onPress as () => void)();
    expect(spies.alert).toHaveBeenCalledExactlyOnceWith(NOTE.title, NOTE.detail);
    expect(onRow).not.toHaveBeenCalled();
  });

  it("leaves an ordinary row's title as the only title element", () => {
    const tree = render({ onPress: onRow });
    const text = tree.find(({ el }) => el.props.children === title)!;
    expect(text.el.props.layout).toEqual({ flex: 1 });
    expect(tree.some(({ el }) => el.type === CompanyProtectionBadge)).toBe(false);
  });
});
