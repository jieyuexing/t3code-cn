/* oxlint-disable t3code/no-untranslated-copy -- 定制设置文案沿用 fork 的中英本地词表 */
import { useLocale } from "gt-react";

const en = {
  cpu: "CPU",
  memory: "Memory",
  disk: "T3 data volume",
  diskUsed: (percent: string) => `${percent} used`,
  diskFree: (free: string) => `${free} free`,
  capacity: (total: string) => `${total} total`,
  diskFreeOf: (free: string, total: string) => `${free} free of ${total}`,
  notReported: "Not reported",
  docker: "Docker",
  wsl: "Default WSL",
  refresh: "Refresh",
  refreshDocker: (name: string) => `Refresh Docker on ${name}`,
  containers: (count: number) => (count === 1 ? "1 container" : `${count} containers`),
  checkedAt: (time: string) => `Checked ${time}`,
  dockerStatus: {
    idle: "Not checked",
    loading: "Checking…",
    disconnected: "Environment disconnected",
    forbidden: "This session cannot check Docker",
    expired: "Session expired. Reconnect and try again.",
    unsupported: "This T3 version does not support Docker status",
    missing: "Docker CLI not found",
    denied: "Docker access denied",
    unavailable: "Docker engine unavailable",
    timeout: "Docker check timed out",
    invalid: "Invalid Docker response",
    error: "Could not check Docker",
    empty: "No running containers",
  },
};

const zh: typeof en = {
  cpu: "CPU",
  memory: "内存",
  disk: "T3 数据卷",
  diskUsed: (percent) => `已用 ${percent}`,
  diskFree: (free) => `可用 ${free}`,
  capacity: (total) => `共 ${total}`,
  diskFreeOf: (free, total) => `可用 ${free} / ${total}`,
  notReported: "无数据",
  docker: "Docker",
  wsl: "默认 WSL",
  refresh: "刷新",
  refreshDocker: (name) => `刷新「${name}」的 Docker 状态`,
  containers: (count) => `${count} 个容器`,
  checkedAt: (time) => `查询于 ${time}`,
  dockerStatus: {
    idle: "未查询",
    loading: "查询中…",
    disconnected: "环境已断开",
    forbidden: "当前会话无权查询 Docker",
    expired: "会话已过期，请重新连接后重试。",
    unsupported: "当前 T3 版本不支持 Docker 状态",
    missing: "未找到 Docker CLI",
    denied: "没有 Docker 访问权限",
    unavailable: "Docker 引擎不可用",
    timeout: "Docker 查询超时",
    invalid: "Docker 返回的数据无效",
    error: "Docker 查询失败",
    empty: "没有运行中的容器",
  },
};

export function useEnvironmentStatusCopy(): typeof en {
  return useLocale()?.toLowerCase().startsWith("zh") ? zh : en;
}
