// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the AI sheet reads app atoms and the draft store, so the test stands those in and keeps the real thread-role rules.
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { researchTagFor } from "@t3tools/client-runtime/state/research-threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { v2ThreadShell } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";

type Children = { readonly children?: ReactNode };

const app = vi.hoisted(() => ({
  threads: [] as Array<unknown>,
  operable: true,
  drafts: new Map<string, string>(),
  created: undefined as { environmentId: string; threadId: string } | undefined,
  requests: [] as Array<{ main: unknown; start: string }>,
}));

vi.mock("react-native", () => ({
  View: (props: Children) => <div>{props.children}</div>,
  ScrollView: (props: Children) => <div>{props.children}</div>,
  TextInput: () => null,
  Pressable: (
    props: Children & { readonly accessibilityLabel?: string; readonly onPress?: () => void },
  ) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: (atom: () => unknown) => atom() }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children) => <p>{props.children}</p>,
}));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: (props: Children) => <>{props.children}</> }));
vi.mock("../../state/threads", () => ({ steadyNavigationThreadShellsAtom: () => app.threads }));
vi.mock("../../state/thread-outbox", () => ({
  threadOutboxManager: { queuedMessagesByThreadKeyAtom: () => ({}) },
}));
vi.mock("../../state/thread-row-permissions-atom", () => ({
  threadRowPermissionsAtom: () => new Map([["env", { canOperateThread: app.operable }]]),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  composerDraftsAtom: () => ({}),
  createNewTaskDraft: () => "new-task",
  waitForComposerDraftsLoaded: async () => {},
  getComposerDraftSnapshot: (key: string) => ({ text: app.drafts.get(key) ?? "" }),
  insertComposerDraftContext: (key: string, insertion: { text: string }) => {
    app.drafts.set(key, `${app.drafts.get(key) ?? ""}${insertion.text}`);
    return true;
  },
  setComposerDraftText: (key: string, text: string) => app.drafts.set(key, text),
}));
vi.mock("../research/mobileResearch.cn", async () => {
  const { researchRoles } = await import("@t3tools/client-runtime/mobile-research/threads");
  return {
    researchRolesAtom: () => researchRoles(app.threads as never, app.threads as never),
    researchActions: {
      create: async (
        main: unknown,
        start: string,
        seed: { write: (ref: unknown) => Promise<unknown> },
      ) => {
        app.requests.push({ main, start });
        if (app.created) await seed.write(app.created);
        return app.created;
      },
    },
  };
});
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("./videoDiscussionStore.cn", () => ({ loadVideoDiscussions: () => [] }));

import { BrowserAiSheet } from "./BrowserSheets.cn";
import { deliverQuoteToChildThread } from "./browserAi.cn";
import { BROWSER_AI_PRESETS } from "./browserQuote.cn";

const roots: Root[] = [];

function thread(id: string, mainId?: string) {
  const shell = presentThreadShell(EnvironmentId.make("env"), {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    title: id,
  });
  const tags = mainId ? [ThreadTag.make(researchTagFor(ThreadId.make(mainId)))] : [];
  return { ...shell, source: { ...shell.source, tags } };
}

function mount(busy = false) {
  const onRun = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<BrowserAiSheet busy={busy} onRun={onRun} onDismiss={() => {}} />));
  const childButtons = () => [
    ...container.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
  ];
  return { onRun, childButtons };
}

const quote = {
  kind: "selection" as const,
  title: "帖子",
  url: "https://x.com/someone/status/1",
  text: "12 条原则",
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  app.threads = [thread("main"), thread("child", "main")];
  app.operable = true;
  app.drafts.clear();
  app.requests = [];
  app.created = { environmentId: "env", threadId: "new-child" };
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("offers a child thread only on rows that can head one, and passes that row", () => {
  const sheet = mount();
  const [button, ...rest] = sheet.childButtons();
  expect(rest).toEqual([]);
  expect(button?.getAttribute("aria-label")).toBe("在「main」下新建子会话");
  act(() => button?.click());
  expect(sheet.onRun).toHaveBeenCalledWith(null, { kind: "child", main: app.threads[0] }, "main");

  const running = mount(true);
  act(() => running.childButtons()[0]?.click());
  expect(running.onRun).not.toHaveBeenCalled();

  app.operable = false;
  expect(mount().childButtons()).toEqual([]);
});

it("writes the quote and preset into the new child's draft only, unsent", async () => {
  const main = thread("main");
  const preset = BROWSER_AI_PRESETS[0]!;
  expect(await deliverQuoteToChildThread(quote, preset, main)).toBe(true);
  expect(app.requests).toEqual([{ main, start: "blank" }]);
  expect([...app.drafts.keys()]).toEqual(["env:new-child"]);
  expect(app.drafts.get("env:new-child")).toContain("t3-context://");
  expect(app.drafts.get("env:new-child")?.endsWith(preset.prompt)).toBe(true);

  app.drafts.clear();
  app.created = undefined;
  expect(await deliverQuoteToChildThread(quote, preset, main)).toBe(false);
  expect(app.drafts.size).toBe(0);
});
