import { useGT } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";

import { SidebarHeaderIconButton } from "~/components/sidebar/SidebarThreadHeader";

import { useSshStore } from "./sshStore.cn";

export function SshSidebarToggle() {
  const gt = useGT();
  const setOpen = useSshStore((store) => store.setOpen);
  return (
    <SidebarHeaderIconButton label={gt`Remote terminal`} onClick={() => setOpen(true)}>
      <SquareTerminalIcon />
    </SidebarHeaderIconButton>
  );
}
