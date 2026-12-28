const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

// 持续活动通知的状态栏小图标来自原生模块 t3-agent-notifications，是上游标志。
// 应用资源覆盖同名库资源，独立品牌版因此不用改原生模块。
module.exports = function withAndroidYuezhanNotificationIcon(config, { pathData, viewport }) {
  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const directory = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app/src/main/res/drawable",
      );
      await fs.promises.mkdir(directory, { recursive: true });
      await fs.promises.writeFile(
        path.join(directory, "agent_activity_mark.xml"),
        `<vector xmlns:android="http://schemas.android.com/apk/res/android"
  android:width="24dp"
  android:height="24dp"
  android:viewportWidth="${viewport.size}"
  android:viewportHeight="${viewport.size}">
  <group android:translateX="${viewport.offset}" android:translateY="${viewport.offset}">
    <path android:fillColor="#FFFFFFFF" android:pathData="${pathData}" />
  </group>
</vector>
`,
      );
      return modConfig;
    },
  ]);
};
