/* oxlint-disable t3code/no-untranslated-copy -- fork-only UI copy, outside upstream catalogs */
import { SquareTerminalIcon } from "lucide-react";

import { SidebarHeaderIconButton } from "~/components/sidebar/SidebarThreadHeader";

import { useSshStore } from "./sshStore.cn";

export function SshSidebarToggle() {
  const setOpen = useSshStore((store) => store.setOpen);
  return (
    <SidebarHeaderIconButton label="远程终端" onClick={() => setOpen(true)}>
      <SquareTerminalIcon />
    </SidebarHeaderIconButton>
  );
}
