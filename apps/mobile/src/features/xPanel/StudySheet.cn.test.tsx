// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): the sheet reaches the paired computer only through hubJson, so the test drives it with deferred stubs and react-dom.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };
type Call = {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly resolve: (value: unknown) => void;
};

const calls = vi.hoisted((): Array<Call> => []);

vi.mock("react-native", () => ({
  View: (props: Children) => <div>{props.children}</div>,
  ScrollView: (props: Children) => <div>{props.children}</div>,
  Pressable: (props: Children) => <div>{props.children}</div>,
}));
vi.mock("expo-speech", () => ({ stop: () => {}, speak: () => {} }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children) => <p>{props.children}</p>,
}));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: (props: Children) => <>{props.children}</> }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: () => {} }));
vi.mock("./browserHub.cn", () => ({
  hubJson: (_environmentId: unknown, path: string, init: { body: Record<string, unknown> }) =>
    new Promise((resolve) => calls.push({ path, body: init.body, resolve })),
}));

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StudySheet, type StudyRequest } from "./StudySheet.cn";

const roots: Root[] = [];
const env = (id: string) => id as EnvironmentId;
const request = (text: string, context?: string): StudyRequest => ({
  mode: "compose",
  text,
  context,
  pageUrl: "https://x.com/someone/status/1",
  pageTitle: "Post on X",
});

function mount(initial: StudyRequest, environmentId = env("a")) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (next: StudyRequest, nextEnvironment = environmentId) =>
    act(() =>
      root.render(
        <StudySheet request={next} environmentId={nextEnvironment} onDismiss={() => {}} />,
      ),
    );
  render(initial);
  return { render, text: () => container.textContent ?? "" };
}

const answer = (path: string, value: unknown) =>
  act(async () => {
    const call = calls.find((entry) => entry.path === `/browser/study/${path}`);
    if (!call) throw new Error(`no ${path} request`);
    calls.splice(calls.indexOf(call), 1);
    call.resolve(value);
  });
const settle = (resolve: () => void) =>
  act(async () => {
    resolve();
  });
const paths = () => calls.map((call) => call.path);

const quickOk = {
  status: "ok",
  data: {
    schema_version: 1,
    mode: "to_en",
    options: [{ text: "Thanks for sharing.", tone: "neutral", note_zh: "本机直译" }],
    changes: [],
    expressions: [],
    provider: "apple",
  },
};
const fullOk = {
  status: "ok",
  data: {
    schema_version: 1,
    mode: "to_en",
    options: [
      { text: "Thanks for sharing.", tone: "casual", note_zh: "口语" },
      { text: "Much appreciated, I will try it.", tone: "formal", note_zh: "正式" },
    ],
    changes: [],
    expressions: [{ en: "Much appreciated", zh: "非常感谢" }],
  },
};
const fullFailed = { status: "error", code: "compose_timeout", message: "" };

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it("中文同时发完整版与直译，直译不带语境", async () => {
  mount(request("谢谢分享", "上一句"));
  expect(paths()).toEqual(["/browser/study/compose", "/browser/study/compose-quick"]);
  expect(calls[0]?.body).toMatchObject({ text: "谢谢分享", context: "上一句" });
  expect(calls[1]?.body).toEqual({
    text: "谢谢分享",
    pageUrl: "https://x.com/someone/status/1",
    pageTitle: "Post on X",
  });
});

it("英文改写不请求直译", async () => {
  mount(request("I am very agree with you."));
  expect(paths()).toEqual(["/browser/study/compose"]);
});

it("直译先到：先显示并提示更多说法；完整版补上后直译仍在第一位且不重复", async () => {
  const view = mount(request("谢谢分享"));
  expect(view.text()).toContain("Generating");
  await answer("compose-quick", quickOk);
  expect(view.text()).toContain("Thanks for sharing.");
  expect(view.text()).toContain("Generating more suggestions…");
  expect(view.text()).not.toContain("Generating…");

  await answer("compose", fullOk);
  const text = view.text();
  expect(text).not.toContain("Generating more suggestions…");
  expect(text).toContain("本机直译 · 口语");
  expect(text.indexOf("本机直译")).toBeLessThan(text.indexOf("Much appreciated, I will try it."));
  expect(text.split("Thanks for sharing.")).toHaveLength(2);
  expect(text).toContain("Natural expressions");
});

it("完整版先成功：晚到的直译被忽略", async () => {
  const view = mount(request("谢谢分享"));
  await answer("compose", fullOk);
  await answer("compose-quick", quickOk);
  expect(view.text()).not.toContain("本机直译");
  expect(view.text()).toContain("Casual");
});

it("完整版失败：保留已到的直译并说明失败", async () => {
  const view = mount(request("谢谢分享"));
  await answer("compose-quick", quickOk);
  await answer("compose", fullFailed);
  expect(view.text()).toContain("Thanks for sharing.");
  expect(view.text()).toContain("Generation timed out. Try again later.");
  expect(view.text()).not.toContain("Generating more suggestions…");
});

it("直译没有、失败或旧版没有接口时静默，完整版照常", async () => {
  for (const quick of [null, { error: "Not Found" }, { status: "error", code: "haken_outdated" }]) {
    const view = mount(request("谢谢分享"));
    await answer("compose-quick", quick);
    expect(view.text()).toContain("Generating…");
    await answer("compose", fullOk);
    expect(view.text()).toContain("Casual");
    expect(view.text()).not.toContain("本机直译");
    calls.length = 0;
  }
});

it("换选区或换环境后，旧请求晚到的结果不会串进来", async () => {
  const view = mount(request("谢谢分享"));
  const stale = calls.splice(0);
  view.render(request("再见"));
  await settle(() => {
    for (const call of stale) call.resolve(call.path.endsWith("quick") ? quickOk : fullOk);
  });
  expect(view.text()).toContain("Generating…");
  expect(view.text()).not.toContain("Thanks for sharing.");

  const second = calls.splice(0);
  view.render(request("再见"), env("b"));
  await settle(() => {
    for (const call of second) call.resolve(fullOk);
  });
  expect(view.text()).toContain("Generating…");
  expect(view.text()).not.toContain("Casual");
});
