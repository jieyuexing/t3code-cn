// 把上游格式的插件源码打成宿主能装的文件夹：plugin.json 加一个 web.js，React 由宿主提供。
// 用法：node scripts/pack-plugin-cn.mjs <插件源码目录> <输出目录>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { build } from "esbuild";

const [source, output] = process.argv.slice(2).map((path) => NodePath.resolve(path));
if (!source || !output || source === output) {
  throw new Error("用法：node scripts/pack-plugin-cn.mjs <插件源码目录> <输出目录>");
}
const manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(source, "plugin.json"), "utf8"));
if (typeof manifest.entries?.web !== "string") throw new Error("plugin.json 缺少 entries.web。");

await build({
  // 路径都相对源码目录，同一份源码在哪台机器打包都得到相同内容，也不带本机路径；
  // 空的 tsconfigRaw 同理，不受上层 tsconfig 影响。
  absWorkingDir: source,
  entryPoints: [NodePath.join(source, manifest.entries.web)],
  outfile: NodePath.join(output, "web.js"),
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  charset: "utf8",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
  define: { "process.env.NODE_ENV": '"production"' },
  tsconfigRaw: {},
  logLevel: "warning",
});
NodeFS.writeFileSync(
  NodePath.join(output, "plugin.json"),
  `${JSON.stringify({ ...manifest, entries: { web: "web.js" } }, null, 2)}\n`,
);
console.log(`${manifest.id} ${manifest.version} → ${output}`);
