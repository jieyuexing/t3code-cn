import type { ConnectionDiagnosis } from "@t3tools/client-runtime/connection";
import { msg, type M } from "gt-react-native";

// client-runtime 里指本机应用的步骤原句；其余含产品名的句子指对端服务器，不换。
const OWN_APP_STEPS = [
  msg("Connect this device to the internet. T3 Code reconnects on its own."),
  msg("Wait a moment. T3 Code retries on its own."),
  msg("If it keeps waiting, reload or restart T3 Code on this device."),
  msg("Reload or restart T3 Code on this device."),
  msg("Wait a minute. T3 Code retries on its own."),
  msg("Wait a few minutes. T3 Code retries on its own."),
  msg("Restart T3 Code on this device."),
];

export function withOwnAppName(
  diagnosis: ConnectionDiagnosis,
  resolve: M,
  app: string,
): ConnectionDiagnosis {
  const own = new Set<string>(OWN_APP_STEPS.map((step) => resolve(step)));
  return {
    ...diagnosis,
    steps: diagnosis.steps.map((step) => (own.has(step) ? step.replace("T3 Code", app) : step)),
  };
}
