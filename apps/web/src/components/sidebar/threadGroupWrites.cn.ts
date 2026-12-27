// fork: 分组写入逐会话进行。没全部保存时点名没保存的会话，并只重试它们。
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  threadGroupRetries,
  threadGroupRetryNotice,
  type ThreadGroupWrite,
} from "@t3tools/client-runtime/state/thread-group-retry";
import { useGT, useMessages } from "gt-react";

import { readConfirmedThreadShells, readThreadShells } from "../../state/entities";
import { stackedThreadToast, toastManager } from "../ui/toast";

type Write = ThreadGroupWrite<EnvironmentThreadShell>;

/**
 * Shows what was not saved. With `retry` the toast has a Retry button and stays until dismissed.
 * `retry` resolves to the threads that failed again, which it reports itself.
 */
export function useUnsavedThreadGroupsToast() {
  const gt = useGT();
  const m = useMessages();
  return (
    { unsaved, description }: { readonly unsaved: readonly Write[]; readonly description: string },
    retry?: (writes: readonly Write[]) => Promise<readonly unknown[]>,
  ) => {
    let retried = false;
    const id = toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Some threads could not be updated`,
        description,
        data: { fullDescription: true },
        ...(retry && {
          timeout: 0,
          actionProps: {
            children: gt`Retry`,
            onClick: async () => {
              // The toast can still be clicked while it animates out.
              if (retried) return;
              retried = true;
              toastManager.close(id);
              const retries = threadGroupRetries(
                readConfirmedThreadShells(),
                unsaved,
                readThreadShells(),
              );
              if (retries.length > 0 && (await retry(retries)).length > 0) return;
              const notice = threadGroupRetryNotice(retries, m);
              if (notice) toastManager.add({ type: "info", title: notice });
            },
          },
        }),
      }),
    );
  };
}
