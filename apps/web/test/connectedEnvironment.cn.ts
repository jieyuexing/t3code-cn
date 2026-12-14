import { vi } from "vite-plus/test";
import type * as Driver from "../../../packages/client-runtime/src/connection/driver";

// 三组整页用例共用上游内存会话。仅替换网络驱动，在 AppRoot 发现环境前完成注册。
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async () => {
  const [driver, { fakeDriver }, Layer, Effect] = await Promise.all([
    vi.importActual<typeof Driver>(
      "/node_modules/@t3tools/client-runtime/src/connection/driver.ts",
    ),
    import("./fakeEnvironment"),
    import("effect/Layer"),
    import("effect/Effect"),
  ]);
  return {
    ...driver,
    layer: Layer.succeed(driver.ConnectionDriver, {
      ...fakeDriver,
      preflight: () => Effect.succeed("ready" as const),
    }),
  };
});
