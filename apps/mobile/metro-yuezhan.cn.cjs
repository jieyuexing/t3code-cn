const path = require("node:path");
const { pathToFileURL } = require("node:url");

// 独立品牌的安卓包：上游标志图与自用版预设在解析阶段整个换掉，原文件不会进包。
// 键是导入语句解析出的路径，预设按不带扩展名的相对导入匹配。
const REPLACEMENTS = {
  "../../assets/prod/t3-black-web-apple-touch-180.png": "assets/brand-yuezhan/app-mark.png",
  "../../assets/dev/blueprint-web-apple-touch-180.png": "assets/brand-yuezhan/app-mark.png",
  "../../assets/nightly/nightly-web-apple-touch-180.png": "assets/brand-yuezhan/app-mark.png",
  "assets/welcome-motion/mark.png": "assets/brand-yuezhan/welcome-mark.png",
  "assets/welcome-motion/light/mark.png": "assets/brand-yuezhan/welcome-mark-light.png",
  "src/lib/ownerPresets.cn": "src/lib/ownerPresets.public.cn.ts",
};

module.exports = async function withYuezhanAssets(config) {
  const load = (file) => import(pathToFileURL(path.resolve(__dirname, file)).href);
  const { loadRepoEnv } = await load("../../scripts/lib/public-config.ts");
  const { isYuezhanBuild } = await load("src/lib/brand.cn.ts");
  if (!isYuezhanBuild(loadRepoEnv())) return config;

  const replacements = new Map(
    Object.entries(REPLACEMENTS).map(([from, to]) => [
      path.resolve(__dirname, from),
      path.resolve(__dirname, to),
    ]),
  );
  const upstream = config.resolver?.resolveRequest;
  return {
    ...config,
    resolver: {
      ...config.resolver,
      resolveRequest: (context, moduleName, platform) => {
        const replacement =
          platform === "android" && moduleName.startsWith(".")
            ? replacements.get(path.resolve(path.dirname(context.originModulePath), moduleName))
            : undefined;
        return (upstream ?? context.resolveRequest)(context, replacement ?? moduleName, platform);
      },
    },
  };
};
