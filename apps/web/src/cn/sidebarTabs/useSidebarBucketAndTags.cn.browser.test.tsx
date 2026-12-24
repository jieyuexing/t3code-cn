import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { createRef, useImperativeHandle, type Ref } from "react";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { act, render } from "../../../test/render";
import {
  SIDEBAR_EXCLUDED_TAGS_KEY,
  SIDEBAR_TAG_TABS_KEY,
  SIDEBAR_VIEW_STATE_KEY,
} from "./sidebarTabs.logic";
import {
  useSidebarBucketAndTags,
  type UseSidebarBucketAndTagsInput,
} from "./useSidebarBucketAndTags.cn";
import { useSidebarViewNavigation } from "./useSidebarViewNavigation.cn";

const NOW = "2026-12-23T04:00:00.000Z";
const OPTIONS_KEY = "t3code.cn.sidebarListOptionsOff";

function thread(id: string, tags: readonly string[], environmentId = EnvironmentId.make("a")) {
  const shell = makeThreadFixture({ id: ThreadId.make(id), title: id, environmentId });
  return { ...shell, source: { ...shell.source, tags } };
}

function refOf(shell: Pick<ReturnType<typeof thread>, "environmentId" | "id">) {
  return scopeThreadRef(shell.environmentId, shell.id);
}

type State = ReturnType<typeof useSidebarBucketAndTags>;

function HookProbe({ input, output }: { input: UseSidebarBucketAndTagsInput; output: Ref<State> }) {
  const value = useSidebarBucketAndTags(input);
  useImperativeHandle(output, () => value);
  return null;
}

function testStorage(stack: DisposableStack) {
  stack.defer(() => {
    for (const key of [SIDEBAR_EXCLUDED_TAGS_KEY, SIDEBAR_TAG_TABS_KEY, OPTIONS_KEY]) {
      localStorage.removeItem(key);
    }
    sessionStorage.removeItem(SIDEBAR_VIEW_STATE_KEY);
  });
}

async function mountHook(
  stack: AsyncDisposableStack,
  threads: UseSidebarBucketAndTagsInput["threads"],
  overrides: Partial<UseSidebarBucketAndTagsInput> = {},
) {
  const output = createRef<State>();
  const probe = (next: Partial<UseSidebarBucketAndTagsInput>) => (
    <HookProbe
      input={{
        threads,
        listedThreads: threads,
        delegatedUnderParent: new Set(),
        projectDisplayNameByKey: new Map(),
        routeThreadRef: null,
        ...next,
      }}
      output={output}
    />
  );
  // 钩子只读侧栏状态和浏览器存储，没有路由依赖。
  const screen = stack.use(await render(probe(overrides), { router: false, locale: false }));
  const onSwitch = vi.fn();
  return {
    state: () => output.current!,
    props: () => output.current!.getBucketTabsProps(NOW, false, onSwitch, null),
    visible: () => output.current!.filteredThreads.map((item) => item.title),
    onSwitch,
    rerender: (next: Partial<UseSidebarBucketAndTagsInput>) => screen.rerender(probe(next)),
  };
}

function storePinUpdate(...pinnedTags: string[]) {
  localStorage.setItem(SIDEBAR_TAG_TABS_KEY, JSON.stringify({ pinnedTags }));
  window.dispatchEvent(
    new StorageEvent("storage", { key: SIDEBAR_TAG_TABS_KEY, storageArea: localStorage }),
  );
}

it("restores the last deliberate open for each view and clears temporary filters on switching", async () => {
  using storage = new DisposableStack();
  testStorage(storage);
  storePinUpdate("Team", "Writing");
  localStorage.setItem(SIDEBAR_EXCLUDED_TAGS_KEY, JSON.stringify(["Quiet"]));
  const multi = thread("multi", ["team", "Writing", "Quiet"]);
  const writing = thread("writing", ["Writing", "Research"]);
  const plain = thread("plain", []);
  await using mounts = new AsyncDisposableStack();
  const first = await mountHook(mounts, [multi, writing, plain]);

  await act(() => first.state().rememberOpenedThread(refOf(plain)));
  await act(() => first.props().onSelectTag?.("Research"));
  expect(first.visible()).toEqual(["writing"]);
  await act(() => first.props().onSwitchView("tag:team"));
  expect(first.onSwitch).toHaveBeenLastCalledWith(null);
  expect(first.props().selectedTag).toBeNull();
  expect(first.visible()).toEqual(["multi"]);
  await act(() => first.state().rememberOpenedThread(refOf(multi)));
  await act(() => first.props().onSwitchView("tag:writing"));
  expect(first.onSwitch).toHaveBeenLastCalledWith(null);
  await act(() => first.state().rememberOpenedThread(refOf(writing)));
  await act(() => first.props().onSwitchView("tag:team"));
  expect(first.onSwitch).toHaveBeenLastCalledWith(refOf(multi));

  const remounted = await mountHook(mounts, [multi, writing, plain]);
  expect(remounted.state().activeView).toBe("tag:team");
  expect(remounted.onSwitch).not.toHaveBeenCalled();
  await act(() => remounted.props().onSwitchView("tag:writing"));
  expect(remounted.onSwitch).toHaveBeenLastCalledWith(refOf(writing));
  await act(() => remounted.props().onSwitchView("all"));
  expect(remounted.onSwitch).toHaveBeenLastCalledWith(refOf(plain));
  expect(remounted.props().excludedTags).toEqual(["Quiet"]);
  expect(JSON.parse(sessionStorage.getItem(SIDEBAR_VIEW_STATE_KEY)!)).toEqual({
    activeView: "all",
    lastByView: { all: refOf(plain), "tag:team": refOf(multi), "tag:writing": refOf(writing) },
  });
});

it("clears filters hidden by another window's pins while preserving global exclusions", async () => {
  using storage = new DisposableStack();
  testStorage(storage);
  storePinUpdate("Team");
  localStorage.setItem(SIDEBAR_EXCLUDED_TAGS_KEY, JSON.stringify(["Quiet"]));
  const helper = thread("helper", ["Team", "Research"]);
  const report = thread("report", ["Team", "Writing"]);
  const privateThread = thread("quiet", ["Quiet"]);
  await using mounts = new AsyncDisposableStack();
  const hook = await mountHook(mounts, [helper, report, privateThread]);

  await act(() => hook.props().onSelectTag?.("Research"));
  expect(hook.visible()).toEqual(["helper"]);
  await act(() => storePinUpdate("Team", "research", "Quiet"));
  expect(hook.props().selectedTag).toBeNull();
  expect(hook.visible()).toEqual(["helper", "report"]);
  expect(hook.props().excludedTags).toEqual(["Quiet"]);

  await act(() => hook.props().onSwitchView("tag:team"));
  await act(() => hook.props().onToggleExcludedTag?.("Writing"));
  expect(hook.visible()).toEqual(["helper"]);
  await act(() => storePinUpdate("Team", "research", "Quiet", "WRITING"));
  expect(hook.props().excludedTags).toEqual([]);
  expect(hook.visible()).toEqual(["helper", "report"]);
  await act(() => hook.props().onSwitchView("all"));
  expect(hook.props().excludedTags).toEqual(["Quiet"]);
});

it("keeps an unmatched route as a hint until switching and skips invalid saved threads", async () => {
  using storage = new DisposableStack();
  testStorage(storage);
  storePinUpdate("Team", "Writing");
  localStorage.setItem(SIDEBAR_EXCLUDED_TAGS_KEY, JSON.stringify(["Writing"]));
  const good = thread("shared-id", ["Team"]);
  const differentMachine = thread("shared-id", ["Writing"], EnvironmentId.make("b"));
  const external = thread("external", []);
  const archived = { ...thread("archived", ["Writing"]), archivedAt: NOW };
  const threads = [good, differentMachine, external, archived];
  sessionStorage.setItem(
    SIDEBAR_VIEW_STATE_KEY,
    JSON.stringify({
      activeView: "tag:team",
      lastByView: {
        all: refOf(differentMachine),
        "tag:team": refOf(differentMachine),
        "tag:writing": refOf(archived),
      },
    }),
  );
  await using mounts = new AsyncDisposableStack();
  const hook = await mountHook(mounts, threads, { routeThreadRef: refOf(external) });
  expect(hook.props().outsideViewTitle).toBe("external");
  expect(hook.state().findRouteRevealThread(scopedThreadKey(refOf(external)))).toBeUndefined();
  expect(hook.visible()).not.toContain("external");
  await act(() => hook.props().onOpenActiveThreadTags?.());
  expect(hook.state().tagDialogProps.thread).toEqual(external);
  await act(() => hook.props().onSwitchView("tag:writing"));
  expect(hook.onSwitch).toHaveBeenLastCalledWith(null);
  expect(hook.props().outsideViewTitle).toBeNull();
  await act(() => hook.props().onSwitchView("all"));
  expect(hook.onSwitch).toHaveBeenLastCalledWith(null);
  await act(() => hook.props().onSwitchView("tag:team"));
  expect(hook.onSwitch).toHaveBeenLastCalledWith(null);
  await hook.rerender({ routeDraftId: "draft-1" });
  expect(hook.props().outsideViewTitle).toBe("新会话");
  expect(hook.props().canTagActiveThread).toBe(false);

  await act(() => {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(["tagFilterBar"]));
    window.dispatchEvent(
      new StorageEvent("storage", { key: OPTIONS_KEY, storageArea: localStorage }),
    );
  });
  expect(hook.state().activeView).toBe("all");
  expect(hook.props().hidden).toBe(true);
  expect(hook.visible()).toContain("external");
  expect(hook.visible().filter((title) => title === "shared-id")).toHaveLength(2);
  expect(JSON.parse(sessionStorage.getItem(SIDEBAR_VIEW_STATE_KEY)!).activeView).toBe("all");
});

it("checks the represented ancestor and tracks a promoted draft by its real thread", async () => {
  using storage = new DisposableStack();
  testStorage(storage);
  storePinUpdate("Team", "Writing");
  const parent = thread("parent", ["Team"]);
  const child = makeThreadFixture({
    id: ThreadId.make("child"),
    environmentId: parent.environmentId,
    title: "child",
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    },
  });
  const promoted = thread("promoted", []);
  await using mounts = new AsyncDisposableStack();
  const hook = await mountHook(mounts, [parent, child, promoted], {
    routeThreadRef: refOf(child),
  });
  await act(() => hook.props().onSwitchView("tag:team"));
  await hook.rerender({ routeDraftId: "draft-1" });
  expect(hook.props().outsideViewTitle).toBe("新会话");
  await hook.rerender({ routeThreadRef: refOf(child) });
  const parentKey = scopedThreadKey(refOf(parent));
  expect(hook.state().routeRowThreadKey).toBe(parentKey);
  expect(hook.state().findRouteRevealThread(parentKey)).toBe(parent);
  expect(hook.props().outsideViewTitle).toBeNull();
  expect(hook.props().canTagActiveThread).toBe(true);

  await hook.rerender({ routeDraftId: "draft-2" });
  await act(() => hook.props().onSwitchView("tag:writing"));
  expect(hook.props().outsideViewTitle).toBeNull();
  await hook.rerender({ routeDraftId: "draft-2", routeThreadRef: refOf(promoted) });
  expect(hook.props().outsideViewTitle).toBe("promoted");
  await act(() => hook.props().onSwitchView("tag:team"));
  await hook.rerender({ routeThreadRef: refOf(promoted) });
  expect(hook.props().outsideViewTitle).toBeNull();
});

it("remembers only deliberate sidebar opens that land on the requested thread", async () => {
  const first = refOf(thread("first", []));
  const second = refOf(thread("second", []));
  let routeKey = scopedThreadKey(first);
  const navigate = vi.fn<(ref: ScopedThreadRef) => Promise<void>>();
  const remember = vi.fn();
  const resetSidebar = vi.fn();
  const output = createRef<ReturnType<typeof useSidebarViewNavigation>>();
  function NavigationProbe() {
    const actions = useSidebarViewNavigation({
      navigate,
      routeThreadKey: scopedThreadKey(first),
      readRouteThreadKey: () => routeKey,
      remember,
      resetSidebar,
    });
    useImperativeHandle(output, () => actions);
    return null;
  }
  await using _screen = await render(<NavigationProbe />, { router: false, locale: false });
  const actions = output.current!;

  const pending = Promise.withResolvers<void>();
  navigate.mockReturnValueOnce(pending.promise);
  await act(() => actions.navigateToThread(second));
  expect(remember).not.toHaveBeenCalled();
  await act(() => pending.resolve());
  expect(remember).not.toHaveBeenCalled();

  navigate.mockRejectedValueOnce(new Error("navigation failed"));
  await act(() => actions.navigateToThread(second));
  expect(remember).not.toHaveBeenCalled();

  const landOnSecond = async () => {
    routeKey = scopedThreadKey(second);
  };
  navigate.mockImplementation(landOnSecond);
  await act(() => actions.switchSidebarView(null));
  await act(() => actions.switchSidebarView(first));
  expect(navigate).toHaveBeenCalledTimes(2);
  await act(() => actions.switchSidebarView(second));
  expect(resetSidebar).toHaveBeenCalledTimes(3);
  expect(navigate).toHaveBeenLastCalledWith(second);
  expect(remember).not.toHaveBeenCalled();

  await act(() => actions.navigateToThread(second));
  expect(remember).toHaveBeenCalledExactlyOnceWith(second);
});
