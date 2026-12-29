import { T, msg, useMessages } from "gt-react";

import {
  SIDEBAR_LIST_OPTIONS,
  toggledOff,
  useSidebarListOptionsOff,
  type SidebarListOptionId,
} from "../sidebar/sidebarListOptions.cn";
import { CustomTag } from "../../cn/settings/CustomTag.cn";
import { cn } from "../../lib/utils";
import { Switch } from "../ui/switch";

// 只管「工作中」或按状态排序的选项，固定目录打开时点了也没有效果，置灰。
const INERT_WITH_FIXED_TREE: ReadonlySet<SidebarListOptionId> = new Set([
  "groupsJoinWorking",
  "workingSoloRow",
  "folderStatusOrder",
  "folderWorkingShelf",
]);

// fork 改动里不设开关的几项：修显示问题或跟随上面的布局，列在这里让人看得见。
const FIXED_CHANGES = [
  msg("Hover buttons float over the end of a row, so its height never changes."),
  msg(
    "With Fixed directory off, group rows draw no connector line, and in Working a group is a small grey caption above its rows.",
  ),
  msg("Group rows follow the hidden items and title wrapping above."),
] as const;

/** fork：「侧边栏线程行」对话框里的「列表与分组」一节。 */
export function SidebarListOptionsSection() {
  const m = useMessages();
  const [off, setOff] = useSidebarListOptionsOff();
  const fixedTree = !off.includes("fixedTree");
  return (
    <section className="flex flex-col gap-2">
      <span id="sidebar-list-options-label" className="text-xs text-muted-foreground">
        <T>Lists and groups</T>
      </span>
      <div
        role="group"
        aria-labelledby="sidebar-list-options-label"
        className="flex flex-col divide-y divide-border rounded-lg border border-border"
      >
        {SIDEBAR_LIST_OPTIONS.map((option) => {
          const inert = fixedTree && INERT_WITH_FIXED_TREE.has(option.id);
          return (
            <label
              key={option.id}
              data-sidebar-list-option={option.id}
              className={cn(
                "flex items-center gap-3 px-3 py-2",
                inert ? "opacity-60" : "cursor-pointer",
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-1.5 text-sm">
                  {m(option.label)}
                  <CustomTag />
                </span>
                <span className="text-xs text-muted-foreground">{m(option.description)}</span>
              </span>
              <Switch
                size="sm"
                disabled={inert}
                checked={!off.includes(option.id)}
                onCheckedChange={(checked) => setOff(toggledOff(off, option.id, Boolean(checked)))}
              />
            </label>
          );
        })}
      </div>
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>
          <T>Always on:</T>
        </span>
        <ul className="list-disc ps-4">
          {FIXED_CHANGES.map((change) => (
            <li key={change}>{m(change)}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
