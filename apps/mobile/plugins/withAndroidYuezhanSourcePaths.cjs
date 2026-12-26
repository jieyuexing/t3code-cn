const { withAppBuildGradle } = require("expo/config-plugins");

const MARKER = "// yuezhan: neutral source paths";

// 原生代码里的 __FILE__ 会把构建机目录编进 .so，编译时换成中性前缀。
const SNIPPET = `
${MARKER}
def yuezhanPrefixMaps = [
    "-ffile-prefix-map=" + new File(rootDir, "../../..").canonicalPath + "=/src",
    "-ffile-prefix-map=" + gradle.gradleUserHomeDir.canonicalPath + "=/gradle",
]
android.defaultConfig.externalNativeBuild.cmake {
    cFlags(*yuezhanPrefixMaps)
    cppFlags(*yuezhanPrefixMaps)
}
`;

module.exports = function withAndroidYuezhanSourcePaths(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (!modConfig.modResults.contents.includes(MARKER)) {
      modConfig.modResults.contents += SNIPPET;
    }
    return modConfig;
  });
};
