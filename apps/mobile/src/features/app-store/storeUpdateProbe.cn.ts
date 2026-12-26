import { createHourlyCheck } from "@t3tools/client-runtime/app-store";

/** 商店更新探测。没有商店条目的发行版不读取版本，也不订阅前台事件。 */
export function installStoreUpdateProbe(input: {
  readonly listed: boolean;
  readonly read: () => Promise<string | null>;
  readonly publish: (update: string | null) => void;
  readonly whenReady: () => Promise<void>;
  readonly subscribeActive: (onActive: () => void) => () => void;
}): () => void {
  if (!input.listed) return () => {};
  const check = createHourlyCheck(async () => input.publish(await input.read()));
  const checkAfterLaunch = () => void input.whenReady().then(check);
  checkAfterLaunch();
  return input.subscribeActive(checkAfterLaunch);
}
