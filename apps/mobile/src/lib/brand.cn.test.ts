import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionAttemptError,
  presentConnectionDiagnosis,
} from "@t3tools/client-runtime/connection";
import { promptLinkErrorMessage } from "@t3tools/shared/promptLinksCopy";
import { mSource } from "gt-react-native";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withOwnAppName } from "../features/connection/connectionSelfName.cn";
import { buildSubscriptionUsageSnapshot } from "../widgets/subscriptionUsageSnapshot";
import {
  YUEZHAN_COLORS,
  YUEZHAN_MARK,
  YUEZHAN_NOTIFICATION_VIEWPORT,
  yuezhanNameFor,
} from "./brand.cn";

const mobileRoot = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
const NOTIFICATION_PLUGIN = "./plugins/withAndroidYuezhanNotificationIcon.cjs";
const SOURCE_PATHS_PLUGIN = "./plugins/withAndroidYuezhanSourcePaths.cjs";
const withYuezhanAssets = NodeModule.createRequire(import.meta.url)("../../metro-yuezhan.cn.cjs");

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string, brand = "") {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  vi.stubEnv("T3CODE_MOBILE_BRAND", brand);
  return (await import("../../app.config.ts")).default;
}

function pngSize(path: string): string {
  const header = NodeFS.readFileSync(NodePath.join(mobileRoot, path));
  return `${header.readUInt32BE(16)}x${header.readUInt32BE(20)}`;
}

const pluginNamed = (plugins: ReadonlyArray<unknown> = [], name: string) =>
  plugins.find((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === name);

/** 随品牌开关变化的两处原生资源来源：小组件内置布局和深色启动底色。 */
function nativeFallbacks(config: Awaited<ReturnType<typeof loadConfig>>) {
  const [, widgets] = pluginNamed(config.plugins, "expo-widgets") as [
    string,
    { widgets: ReadonlyArray<{ name: string; android?: { initialLayout?: string } }> },
  ];
  const [, splash] = pluginNamed(config.plugins, "expo-splash-screen") as [
    string,
    { dark: { backgroundColor: string } },
  ];
  return [
    widgets.widgets.find((widget) => widget.name === "SubscriptionUsage")?.android?.initialLayout,
    splash.dark.backgroundColor,
  ];
}

describe("月栈独立品牌的构建配置", () => {
  it("不设品牌开关时沿用上游名称和图标", async () => {
    const config = await loadConfig("production");
    expect(config.name).toBe("T3 Code");
    expect(config.locales).toBeUndefined();
    expect(config.extra).not.toHaveProperty("brand");
    expect(config.android?.adaptiveIcon?.foregroundImage).toBe(
      "./assets/android-icon-foreground.png",
    );
    expect(pluginNamed(config.plugins, NOTIFICATION_PLUGIN)).toBeUndefined();
    expect(pluginNamed(config.plugins, SOURCE_PATHS_PLUGIN)).toBeUndefined();
  });

  it("正式版启用品牌时换名称和安卓图标，保留可覆盖安装的标识", async () => {
    const upstream = await loadConfig("production");
    const config = await loadConfig("production", "yuezhan");
    expect(config.name).toBe("Yuezhan");
    expect(Object.keys(config.locales ?? {})).toEqual(["zh", "zh-Hant", "zh-TW", "zh-HK", "zh-MO"]);
    for (const locale of Object.values(config.locales ?? {})) {
      expect(locale).toEqual({ android: { app_name: "月栈" } });
    }
    expect(config.extra?.brand).toBe("yuezhan");
    expect(config.android?.package).toBe("com.t3tools.t3code");
    expect([config.scheme, config.slug]).toEqual([upstream.scheme, upstream.slug]);
    expect(config.ios).toEqual(upstream.ios);
    expect(pluginNamed(config.plugins, NOTIFICATION_PLUGIN)).toEqual([
      NOTIFICATION_PLUGIN,
      { pathData: YUEZHAN_MARK.path, viewport: YUEZHAN_NOTIFICATION_VIEWPORT },
    ]);
    expect(pluginNamed(config.plugins, SOURCE_PATHS_PLUGIN)).toBeDefined();
    expect(JSON.stringify([config.icon, config.android, config.plugins])).not.toMatch(
      /android-icon-(foreground|mark)|android-notification-icon|assets\/prod/,
    );

    const adaptive = config.android?.adaptiveIcon;
    const [, notifications] = pluginNamed(config.plugins, "expo-notifications") as [
      string,
      { icon: string; color: string },
    ];
    expect(adaptive?.backgroundColor).toBe("#000000");
    expect(notifications.color).toBe(YUEZHAN_COLORS.notificationAccent);
    expect(
      [
        config.android?.icon,
        adaptive?.foregroundImage,
        adaptive?.backgroundImage,
        adaptive?.monochromeImage,
        notifications.icon,
      ].map((path) => pngSize(path!)),
    ).toEqual(["1024x1024", "432x432", "432x432", "432x432", "96x96"]);
  });

  it("实际生成的自适应前景四角在安全圆内，单色图标保留完整形状", () => {
    const require = NodeModule.createRequire(
      new URL("../../../../scripts/package.json", import.meta.url),
    );
    const { PNG } = require("pngjs") as {
      PNG: { sync: { read: (input: Buffer) => { width: number; height: number; data: Buffer } } };
    };
    const assets = NodePath.join(mobileRoot, "assets/brand-yuezhan");
    const foreground = NodeFS.readFileSync(NodePath.join(assets, "adaptive-foreground.png"));
    const monochrome = NodeFS.readFileSync(NodePath.join(assets, "monochrome.png"));
    expect(monochrome.equals(foreground)).toBe(true);

    const { width, height, data } = PNG.sync.read(foreground);
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] === 0) continue;
      const pixel = (offset - 3) / 4;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1);
      maxY = Math.max(maxY, y + 1);
    }
    expect(maxX - minX).toBe(maxY - minY);
    expect(maxX - minX).toBeGreaterThan(0);
    const x = Math.max(width / 2 - minX, maxX - width / 2);
    const y = Math.max(height / 2 - minY, maxY - height / 2);
    expect(Math.hypot(x, y)).toBeLessThanOrEqual((width * 33) / 108);
  });

  it("小组件内置兜底和深色启动底色只在品牌版替换", async () => {
    expect(nativeFallbacks(await loadConfig("production"))).toEqual([
      "./src/widgets/SubscriptionUsage.android.tsx",
      "#0a0a0a",
    ]);
    const [layout, background] = nativeFallbacks(await loadConfig("production", "yuezhan"));
    expect([layout, background]).toEqual([
      "./src/widgets/SubscriptionUsage.yuezhan.tsx",
      "#000000",
    ]);
    expect(NodeFS.existsSync(NodePath.join(mobileRoot, layout!))).toBe(true);
  });

  it("品牌版安卓在解析阶段换掉上游标志图，其他构建不接管解析", async () => {
    const asIs = (_context: unknown, moduleName: string) => moduleName;
    const context = {
      originModulePath: NodePath.join(mobileRoot, "src/components/brandAssets.ts"),
      resolveRequest: asIs,
    };
    const upstreamIcon = "../../../../assets/prod/t3-black-web-apple-touch-180.png";
    // 上游改了原图文件名时，这里先失败，避免新图悄悄进包。
    expect(NodeFS.existsSync(NodePath.resolve(context.originModulePath, "..", upstreamIcon))).toBe(
      true,
    );

    vi.stubEnv("APP_VARIANT", "production");
    vi.stubEnv("T3CODE_MOBILE_BRAND", "yuezhan");
    const { resolveRequest } = (await withYuezhanAssets({ resolver: {} })).resolver;
    expect(resolveRequest(context, upstreamIcon, "android")).toBe(
      NodePath.join(mobileRoot, "assets/brand-yuezhan/app-mark.png"),
    );
    expect(resolveRequest(context, upstreamIcon, "ios")).toBe(upstreamIcon);

    // 每个引用方都要换到公开预设，漏一处就会把自用规则打进包。
    for (const importer of [
      "src/features/home/tags/threadTags.cn.ts",
      "src/features/xPanel/dubBridge.cn.ts",
      "src/features/xPanel/studyLogic.cn.ts",
    ]) {
      const originModulePath = NodePath.join(mobileRoot, importer);
      const specifier = /from "(\.[./]*\/lib\/ownerPresets\.cn)"/.exec(
        NodeFS.readFileSync(originModulePath, "utf8"),
      )?.[1];
      const from = { originModulePath, resolveRequest: asIs };
      expect(resolveRequest(from, specifier, "android")).toBe(
        NodePath.join(mobileRoot, "src/lib/ownerPresets.public.cn.ts"),
      );
      expect(resolveRequest(from, specifier, "ios")).toBe(specifier);
    }

    vi.stubEnv("T3CODE_MOBILE_BRAND", "");
    expect(await withYuezhanAssets({ resolver: {} })).toEqual({ resolver: {} });
  });

  it.each(["development", "preview"])("%s 版忽略品牌开关", async (variant) => {
    expect(await loadConfig(variant, "yuezhan")).toEqual(await loadConfig(variant));
  });

  it("自建安卓打包脚本在正式版构建行打开品牌开关", () => {
    const script = NodeFS.readFileSync(
      NodePath.join(mobileRoot, "../../scripts/build-android-apk-cn.sh"),
      "utf8",
    );
    expect(script).toMatch(/^.*export APP_VARIANT=production .*T3CODE_MOBILE_BRAND=yuezhan/m);
  });
});

describe("应用内名称", () => {
  it("中文界面叫月栈，其他语言叫 Yuezhan", () => {
    expect(["zh", "en", "ja"].map(yuezhanNameFor)).toEqual(["月栈", "Yuezhan", "Yuezhan"]);
  });

  it("小组件文案使用传入的应用名，默认仍是 T3", () => {
    const textFor = (app?: string) =>
      buildSubscriptionUsageSnapshot(new Map(), "t3code://usage", 6, mSource, app).text?.openApp;
    expect([textFor(), textFor("月栈")]).toEqual(["Open T3", "Open 月栈"]);
  });
});

describe("连接诊断里的自称", () => {
  const stepsFor = (failure: object | null) => {
    const diagnosis = presentConnectionDiagnosis({
      hostLabel: "Mac mini",
      via: "direct",
      state: {
        ...AVAILABLE_CONNECTION_STATE,
        desired: true,
        network: failure === null ? "offline" : "online",
        phase: failure === null ? "offline" : "backoff",
        lastFailure: failure as ConnectionAttemptError | null,
      },
    });
    return withOwnAppName(diagnosis!, mSource, "月栈").steps;
  };

  // 上游改了原句时这里会失败，提醒同步 connectionSelfName.cn.ts。
  it("指本机应用的步骤改用应用名", () => {
    const steps = [
      null,
      { reason: "session-pending" },
      { hop: "device", failureCause: "sign_in_missing" },
      { hop: "tunnel", failureCause: "tunnel_pending" },
      { hop: "relay", failureCause: "relay_error" },
      { hop: "device" },
    ].flatMap(stepsFor);
    expect(steps.filter((step) => step.includes("月栈"))).toHaveLength(7);
    expect(steps.filter((step) => step.includes("T3 Code"))).toEqual([]);
  });

  it("指对端服务器的步骤保持产品名", () => {
    expect(stepsFor({ hop: "server" })[0]).toBe("Make sure T3 Code is running on Mac mini.");
  });
});

describe("无效链接弹窗里的自称", () => {
  // 弹窗在展示处按 "T3 Code" 换成应用名；上游改了原句写法时这里会失败。
  it.each([
    "prompt-too-long",
    "prompt-only-hidden",
    "unreadable-pull-request",
    "unreadable-repository",
  ] as const)("%s 原句写着产品名", (error) => {
    expect(promptLinkErrorMessage(error, mSource)).toContain("T3 Code");
  });
});
