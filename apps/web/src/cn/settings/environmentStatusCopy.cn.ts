import { useGT, plural, part } from "gt-react";

export function useEnvironmentStatusCopy() {
  const gt = useGT();
  return {
    cpu: "CPU",
    memory: gt`Memory`,
    disk: gt`T3 data volume`,
    diskUsed: (percent: string) => gt`${{ percent }} used`,
    diskFree: (free: string) => gt({ context: "available disk volume" })`${{ free }} free`,
    capacity: (total: string) => gt({ context: "total disk volume" })`${{ total }} total`,
    diskFreeOf: (free: string, total: string) =>
      gt({ context: "free and total disk volume" })`${{ free }} free of ${{ total }}`,
    notReported: gt({ context: "host metric unavailable" })`Not reported`,
    docker: "Docker",
    wsl: gt`Default WSL`,
    refresh: gt`Refresh`,
    refreshDocker: (name: string) => gt`Refresh Docker on ${{ name }}`,
    containers: (count: number) =>
      gt`${plural({ count }, { one: part`${{ count }} container`, other: part`${{ count }} containers` })}`,
    checkedAt: (time: string) => gt({ context: "Docker status check time" })`Checked ${{ time }}`,
    dockerStatus: {
      idle: gt({ context: "Docker status" })`Not checked`,
      loading: gt({ context: "Docker status loading" })`Checking…`,
      disconnected: gt`Environment disconnected`,
      forbidden: gt`This session cannot check Docker`,
      expired: gt({ context: "Docker session expired" })`Session expired. Reconnect and try again.`,
      unsupported: gt`This T3 version does not support Docker status`,
      missing: gt`Docker CLI not found`,
      denied: gt`Docker access denied`,
      unavailable: gt`Docker engine unavailable`,
      timeout: gt`Docker check timed out`,
      invalid: gt`Invalid Docker response`,
      error: gt`Could not check Docker`,
      empty: gt`No running containers`,
    },
  };
}
