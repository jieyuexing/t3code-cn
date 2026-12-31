import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-01-01T00:00:00.000Z");

function entry(label: string, total: string | null, checkedAt: string, driver: string) {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("deepseekFixture"),
    driver: ProviderDriverKind.make(driver),
    displayName: "DeepSeek Harness",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unknown" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported" },
      credentialFingerprint: "same-key",
      apiBalance:
        total === null
          ? { status: "failed" }
          : {
              status: "reported",
              available: total !== "0.00",
              balances: [{ currency: "USD", total, toppedUp: total, granted: "0.00" }],
            },
    },
  };
  return [
    EnvironmentId.make(label),
    { entry: { target: { label } }, serverConfig: { providers: [provider] } },
  ] as const;
}

const view = (total: string | null, duplicate = false) => (
  <RegistryContext.Provider value={appAtomRegistry}>
    <UsageLimitsPooled
      now={now}
      presentations={
        new Map([
          entry("Local", total, "2026-01-01T00:00:00.000Z", "acpRegistry"),
          ...(duplicate ? [entry("Remote", "32.45", "2025-12-31T16:00:00.000Z", "opencode")] : []),
        ])
      }
    />
  </RegistryContext.Provider>
);

it("shows the latest exact balance once across environments and drivers", async () => {
  await using screen = await render(view("108.04", true));
  await expect.element(screen.getByRole("heading", { name: "DeepSeek Harness" })).toBeVisible();
  await expect.element(screen.getByText("Local, Remote")).toBeVisible();
  await expect.element(screen.getByText("USD 32.45")).not.toBeInTheDocument();
  await expect.element(screen.getByText("USD 108.04", { exact: true }).first()).toBeVisible();
  await expect
    .element(screen.getByText(/No provider.*reports subscription limits/))
    .not.toBeInTheDocument();
  await screen.rerender(view("109.04"));
  await expect.element(screen.getByText("USD 109.04", { exact: true }).first()).toBeVisible();
});

it("distinguishes a reported zero from a failed refresh", async () => {
  await using screen = await render(view("0.00"), { locale: "zh" });
  await expect.element(screen.getByText("USD 0.00").first()).toBeVisible();
  await expect.element(screen.getByText("不可用", { exact: true })).toBeVisible();
  await screen.rerender(view(null));
  await expect.element(screen.getByText("无法查询 API 余额")).toBeVisible();
  await expect.element(screen.getByText("USD 0.00")).not.toBeInTheDocument();
});
