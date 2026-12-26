// fork 翻译叠加：上游 translations/ 与上游 TAG 逐字一致，fork 新增键只进 translations-cn/。
// check 在临时目录预置“上游+叠加”跑 gt generate，要求结果 = 上游 ∪ 叠加；desktop 无叠加照上游 --check。
// generate 只改写 translations-cn/（新键为英文种子）。用法：node scripts/i18n-cn.mjs check|generate [app ...]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const OVERLAY_APPS = ["web", "mobile"];
const ALL_APPS = [...OVERLAY_APPS, "desktop"];

const readJson = (file) =>
  NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8")) : {};
const writeJson = (file, value) =>
  NodeFS.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const without = (keys, ...others) => keys.filter((key) => others.every((other) => !(key in other)));

// The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
function runGt(cwd, args) {
  return NodeChildProcess.spawnSync(process.execPath, ["node_modules/gt/bin/main.js", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function generateMerged(app) {
  const cwd = NodePath.join(ROOT, "apps", app);
  const config = readJson(NodePath.join(cwd, "gt.config.json"));
  const locales = [config.defaultLocale, ...config.locales];
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `t3-i18n-cn-${app}-`));
  try {
    const catalogs = new Map();
    for (const locale of locales) {
      const upstream = readJson(NodePath.join(cwd, "src/i18n/translations", `${locale}.json`));
      const overlay = readJson(NodePath.join(cwd, "src/i18n/translations-cn", `${locale}.json`));
      catalogs.set(locale, { upstream, overlay });
      writeJson(NodePath.join(tmp, `${locale}.json`), { ...overlay, ...upstream });
    }
    const tmpConfig = NodePath.join(tmp, "gt.config.json");
    writeJson(tmpConfig, {
      ...config,
      files: { gt: { output: NodePath.join(tmp, "[locale].json") } },
    });
    const gt = runGt(cwd, ["generate", "-c", tmpConfig]);
    if (gt.status !== 0) {
      throw new Error(
        `apps/${app}: gt generate 失败\n${gt.error?.message ?? ""}${gt.stdout}${gt.stderr}`,
      );
    }
    for (const locale of locales) {
      catalogs.get(locale).generated = readJson(NodePath.join(tmp, `${locale}.json`));
    }
    return { cwd, locales, catalogs };
  } finally {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkApp(app) {
  if (!OVERLAY_APPS.includes(app)) {
    const gt = runGt(NodePath.join(ROOT, "apps", app), ["generate", "--check"]);
    if (gt.status === 0) return [];
    return [`apps/${app}: 目录与源码不一致\n${gt.error?.message ?? ""}${gt.stdout}${gt.stderr}`];
  }
  const { locales, catalogs } = generateMerged(app);
  const problems = [];
  for (const locale of locales) {
    const { upstream, overlay, generated } = catalogs.get(locale);
    const generatedKeys = Object.keys(generated);
    const overlayKeys = Object.keys(overlay);
    const missing = without(generatedKeys, upstream, overlay);
    const stale = without(overlayKeys, generated);
    const duplicated = overlayKeys.filter((key) => key in upstream);
    const sourceDrift =
      locale === locales[0]
        ? overlayKeys.filter(
            (key) => key in generated && !NodeUtil.isDeepStrictEqual(generated[key], overlay[key]),
          )
        : [];
    for (const [label, keys] of [
      ["源码新增、叠加里还没有的键", missing],
      ["叠加里已无源码使用的键", stale],
      ["叠加与上游重复的键", duplicated],
      ["叠加英文与源码不一致的键", sourceDrift],
    ]) {
      if (keys.length > 0)
        problems.push(
          `apps/${app} ${locale}: ${label} ${keys.length} 个：${keys.slice(0, 5).join(", ")}`,
        );
    }
    if (locale === locales[0]) {
      const unused = without(Object.keys(upstream), generated);
      if (unused.length > 0) {
        console.log(
          `apps/${app}: 上游目录里有 ${unused.length} 个 fork 源码已不用的键（保留不动）：${unused.join(", ")}`,
        );
      }
    }
  }
  return problems;
}

function generateApp(app) {
  if (!OVERLAY_APPS.includes(app)) {
    const gt = runGt(NodePath.join(ROOT, "apps", app), ["generate"]);
    process.stdout.write(`${gt.stdout}${gt.stderr}`);
    if (gt.status !== 0) throw new Error(`apps/${app}: gt generate 失败`);
    return;
  }
  const { cwd, locales, catalogs } = generateMerged(app);
  NodeFS.mkdirSync(NodePath.join(cwd, "src/i18n/translations-cn"), { recursive: true });
  let added = 0;
  for (const locale of locales) {
    const { upstream, overlay, generated } = catalogs.get(locale);
    const next = {};
    for (const key of without(Object.keys(overlay), upstream)) {
      if (key in generated) next[key] = overlay[key];
    }
    for (const key of without(Object.keys(generated), upstream, overlay)) {
      next[key] = generated[key];
      if (locale === "zh") added += 1;
    }
    writeJson(NodePath.join(cwd, "src/i18n/translations-cn", `${locale}.json`), next);
  }
  console.log(
    added > 0
      ? `apps/${app}: translations-cn/ 新增 ${added} 个键（英文种子），需补译 zh`
      : `apps/${app}: translations-cn/ 已与源码同步`,
  );
}

function appsFromCwd() {
  const relative = NodePath.relative(ROOT, process.cwd()).split(NodePath.sep);
  if (relative[0] === "apps" && ALL_APPS.includes(relative[1])) return [relative[1]];
  return ALL_APPS;
}

const [mode, ...requested] = process.argv.slice(2);
// check:changed 传入 apps/web 等目录，手动检查仍支持 web 等短名。
const apps =
  requested.length > 0
    ? requested.map((app) => ALL_APPS.find((name) => app === `apps/${name}`) ?? app)
    : appsFromCwd();
if (mode === "check") {
  const problems = apps.flatMap(checkApp);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error("\n在对应 app 里跑 `vp run i18n:generate` 更新 translations-cn/，再补译新键。");
    process.exitCode = 1;
  } else {
    console.log(
      `i18n 目录（上游 + translations-cn 叠加）与源码一致：${apps.map((app) => `apps/${app}`).join(", ")}`,
    );
  }
} else if (mode === "generate") {
  for (const app of apps) generateApp(app);
} else {
  console.error("用法：node scripts/i18n-cn.mjs check|generate [web|mobile|desktop ...]");
  process.exitCode = 2;
}
