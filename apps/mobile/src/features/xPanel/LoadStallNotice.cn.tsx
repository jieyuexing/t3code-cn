/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { useEffect, useState, type RefObject } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { describeLoad, type LoadTrace } from "./loadWatch.cn";

export function LoadStallNotice({
  failed,
  desktop,
  trace,
  onReload,
  onToggleDesktop,
}: {
  readonly failed: boolean;
  readonly desktop: boolean;
  readonly trace: RefObject<LoadTrace>;
  readonly onReload: () => void;
  readonly onToggleDesktop: () => void;
}) {
  const [diagnosis, setDiagnosis] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 诊断读的是原生事件写进 ref 的记录，按秒刷新
  useEffect(() => {
    const read = () => setDiagnosis(describeLoad(trace.current, Date.now(), desktop));
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [trace, desktop]);

  return (
    <View className="absolute inset-x-0 top-0 gap-2 border-b border-border bg-card px-4 py-3">
      <Text className="text-base font-semibold text-foreground">
        {failed ? "页面打不开" : "页面还没画出来"}
      </Text>
      <View className="flex-row gap-2">
        <Button label="重新加载" tone="primary" onPress={onReload} />
        <Button label={desktop ? "改用手机版" : "改用桌面版"} onPress={onToggleDesktop} />
      </View>
      <Text selectable className="text-xs text-foreground-muted">
        {diagnosis}
      </Text>
    </View>
  );
}
