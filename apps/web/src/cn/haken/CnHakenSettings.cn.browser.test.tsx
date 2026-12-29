import type {
  DesktopHakenBridge,
  HakenMeetingDetailResult,
  HakenMeetingListResult,
  HakenOpenNativeResult,
  HakenTranslateResult,
} from "@t3tools/contracts/hakenDesktop.cn";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { HakenSettingsPanel } from "./CnHakenSettings.cn";

describe("CnHakenSettings", () => {
  it("clears previously loaded meeting summaries and body when read_denied happens", async () => {
    let denyDetail = false;
    const bridge: DesktopHakenBridge = {
      listMeetings: async (): Promise<HakenMeetingListResult> => ({
        ok: true,
        items: [
          {
            id: "m-1",
            kind: "transcript",
            instance: "app",
            title: "Sensitive planning",
            startedAt: "2026-12-28T02:00:00Z",
            endedAt: "2026-12-28T02:30:00Z",
            link: null,
            excerpt: "Private excerpt",
          },
        ],
        limit: 20,
        offset: 0,
        hasMore: false,
      }),
      getMeeting: async (): Promise<HakenMeetingDetailResult> =>
        denyDetail
          ? { ok: false, code: "read_denied", message: "off" }
          : {
              ok: true,
              meeting: {
                id: "m-1",
                kind: "transcript",
                instance: "app",
                title: "Sensitive planning",
                startedAt: "2026-12-28T02:00:00Z",
                endedAt: "2026-12-28T02:30:00Z",
                link: null,
                body: "Secret body line",
                noteSections: [],
                hasUnparsedStructured: false,
              },
            },
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async (): Promise<HakenTranslateResult> => ({
        ok: false,
        code: "study_no_result",
        message: "none",
      }),
      openNative: async (): Promise<HakenOpenNativeResult> => ({
        ok: false,
        code: "open_failed",
        message: "failed",
      }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />);
    await userEvent.click(screen.getByRole("button", { name: "Load meetings" }));
    await expect.element(screen.getByText("Sensitive planning")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Sensitive planning/ }));
    await expect.element(screen.getByText("Secret body line")).toBeVisible();
    denyDetail = true;
    await userEvent.click(screen.getByRole("button", { name: /Sensitive planning/ }));
    await expect.element(screen.getByText("Meeting access is off")).toBeVisible();
    await expect.element(screen.getByText("Private excerpt")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Secret body line")).not.toBeInTheDocument();
  });

  it("translates zh_to_en, clears stale output when input changes, and shows tray fallback on open failure", async () => {
    const bridge: DesktopHakenBridge = {
      listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
      getMeeting: async () => ({ ok: false, code: "not_found", message: "missing" }),
      getMeetingStatus: async () => ({ ok: true, active: true }),
      translate: async (input) =>
        input.direction === "zh_to_en"
          ? {
              ok: true,
              result: {
                direction: "zh_to_en",
                options: [{ tone: "casual", text: "Let's ship it today.", noteZh: "自然口语" }],
                expressions: [],
                provider: "local",
              },
            }
          : {
              ok: true,
              result: {
                direction: "en_to_zh",
                kind: "word",
                text: input.text,
                translation: "短暂的",
                translationProvider: "local",
                headword: "ephemeral",
                dictionaryExcerpt: null,
                phonetics: [{ accent: "us", ipa: "/ɪˈfɛmərəl/", composed: false }],
                senses: [{ pos: "adj.", glossZh: "短暂的", glossEn: null }],
                unavailableCodes: [],
              },
            },
      openNative: async () => ({ ok: false, code: "open_failed", message: "nope" }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />);
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));

    const input = screen.getByLabelText("Text to translate");
    await userEvent.fill(input, "我们今天发版吧");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    await expect.element(screen.getByText("Let's ship it today.")).toBeVisible();
    await expect.element(screen.getByText("自然口语")).toBeVisible();

    let copied = "";
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied = text;
          },
        },
      });
      await userEvent.click(screen.getByRole("button", { name: "Copy" }).first());
      expect(copied).toBe("Let's ship it today.");
    } finally {
      if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    await userEvent.fill(input, "改了输入");
    await expect.element(screen.getByText("Let's ship it today.")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "English → Chinese" }));
    await userEvent.fill(input, "ephemeral");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    await expect.element(screen.getByText("US /ɪˈfɛmərəl/")).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "Native" }));
    await userEvent.click(screen.getByRole("button", { name: "Open" }).first());
    await expect.element(screen.getByText("Could not open the native haken page.")).toBeVisible();
    await expect
      .element(screen.getByText("Open the page from T3 in the Mac menu bar instead."))
      .toBeVisible();
  });

  it("renders full summary.schema.json meeting note with localized headings, owners, timestamps, terms, and partial warning", async () => {
    const bridge: DesktopHakenBridge = {
      listMeetings: async (): Promise<HakenMeetingListResult> => ({
        ok: true,
        items: [
          {
            id: "n-1",
            kind: "note",
            instance: "app",
            title: "",
            startedAt: "2026-12-28T02:00:00Z",
            endedAt: "2026-12-28T02:45:00Z",
            link: null,
            excerpt: "纪要摘要预览",
          },
        ],
        limit: 20,
        offset: 0,
        hasMore: false,
      }),
      getMeeting: async (): Promise<HakenMeetingDetailResult> => ({
        ok: true,
        meeting: {
          id: "n-1",
          kind: "note",
          instance: "app",
          title: "",
          startedAt: "2026-12-28T02:00:00Z",
          endedAt: "2026-12-28T02:45:00Z",
          link: null,
          body: "SUM_MARK 整体结论摘要",
          noteSections: [
            {
              kind: "topics",
              items: [
                {
                  title: "TOPIC_TITLE_MARK 托盘与权限边界",
                  text: "TOPIC_DETAIL_MARK 敏感录制控制保留在原生端",
                  timestampSeconds: 65,
                  endSeconds: 185,
                },
              ],
            },
            {
              kind: "decisions",
              items: [
                {
                  text: "DECISION_MARK 先部署原生组件再开放设置链接",
                  owner: "DECISION_OWNER 张三",
                  timestampSeconds: 210,
                },
              ],
            },
            {
              kind: "action_items",
              items: [
                {
                  text: "ACTION_MARK 补齐完整纪要解析测试",
                  owner: "ACTION_OWNER 李四",
                  timestampSeconds: 300,
                },
              ],
            },
            {
              kind: "open_questions",
              items: [
                {
                  text: "OPENQ_MARK 旧版应用是否弹出更新提示",
                  owner: "OPENQ_OWNER 王五",
                  timestampSeconds: 420,
                },
              ],
            },
            {
              kind: "key_statements",
              items: [
                {
                  text: "KEYST_MARK 拒读后立即清空已加载正文",
                  owner: "KEYST_OWNER 赵六",
                  timestampSeconds: 510,
                },
              ],
            },
            {
              kind: "terms",
              items: [
                {
                  title: "TERM_MARK haken-desktop",
                  text: "TERM_DESC_MARK 受控只读会议与翻译桌面桥接",
                  heard: ["TERM_HEARD_MARK 哈肯桌面"],
                  timestampSeconds: 605,
                },
              ],
            },
          ],
          hasUnparsedStructured: true,
        },
      }),
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async () => ({ ok: false, code: "study_no_result", message: "none" }),
      openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />, { locale: "zh" });
    await userEvent.click(screen.getByRole("button", { name: "加载会议记录" }));
    const noteButton = screen.getByRole("button", { name: /会议纪要 ·/ });
    await expect.element(noteButton).toBeVisible();
    await userEvent.click(noteButton);

    for (const heading of ["议题", "结论", "待办", "待确认", "关键陈述", "术语"]) {
      await expect
        .element(screen.getByRole("heading", { name: heading, level: 4, exact: true }))
        .toBeVisible();
    }
    for (const marker of [
      "SUM_MARK 整体结论摘要",
      "TOPIC_TITLE_MARK 托盘与权限边界",
      "TOPIC_DETAIL_MARK 敏感录制控制保留在原生端",
      "01:05 – 03:05",
      "DECISION_MARK 先部署原生组件再开放设置链接",
      "DECISION_OWNER 张三",
      "03:30",
      "ACTION_MARK 补齐完整纪要解析测试",
      "ACTION_OWNER 李四",
      "05:00",
      "OPENQ_MARK 旧版应用是否弹出更新提示",
      "OPENQ_OWNER 王五",
      "07:00",
      "KEYST_MARK 拒读后立即清空已加载正文",
      "KEYST_OWNER 赵六",
      "08:30",
      "TERM_MARK haken-desktop",
      "TERM_DESC_MARK 受控只读会议与翻译桌面桥接",
      "听到的写法：TERM_HEARD_MARK 哈肯桌面",
      "10:05",
      "部分纪要内容无法解析，已显示其余内容。",
    ]) {
      await expect.element(screen.getByText(marker, { exact: false })).toBeVisible();
    }
  });

  it("keeps translation draft and single-in-flight busy guard across input edits and tab switches", async () => {
    let calls = 0;
    let resolveFirst: ((value: HakenTranslateResult) => void) | undefined;
    const bridge: DesktopHakenBridge = {
      listMeetings: async () => ({ ok: true, items: [], limit: 20, offset: 0, hasMore: false }),
      getMeeting: async () => ({ ok: false, code: "not_found", message: "missing" }),
      getMeetingStatus: async () => ({ ok: true, active: false }),
      translate: async () => {
        calls += 1;
        return new Promise<HakenTranslateResult>((resolve) => {
          resolveFirst = resolve;
        });
      },
      openNative: async () => ({ ok: false, code: "open_failed", message: "failed" }),
    };

    await using screen = await render(<HakenSettingsPanel bridge={bridge} />);
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));

    const input = screen.getByLabelText("Text to translate");
    await userEvent.fill(input, "第一条输入");
    await userEvent.click(screen.getByRole("button", { name: "Translate" }));
    expect(calls).toBe(1);
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();

    // Edit draft while first call is in flight: stale result must be dropped and button stays busy.
    await userEvent.fill(input, "第二条输入");
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "Meetings" }));
    await userEvent.click(screen.getByRole("tab", { name: "Translation" }));
    await expect.element(input).toHaveValue("第二条输入");
    await expect.element(screen.getByRole("button", { name: "Translating…" })).toBeDisabled();

    resolveFirst?.({
      ok: true,
      result: {
        direction: "zh_to_en",
        options: [{ tone: "casual", text: "Stale English output.", noteZh: "过期结果" }],
        expressions: [],
        provider: "local",
      },
    });
    await expect.element(screen.getByRole("button", { name: "Translate" })).toBeEnabled();
    await expect.element(screen.getByText("Stale English output.")).not.toBeInTheDocument();
    expect(calls).toBe(1);
  });
});
