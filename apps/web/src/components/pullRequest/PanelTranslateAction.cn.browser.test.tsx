import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  settings: null as ServerSettings | null,
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: () => Atom.make(state.settings),
    },
  };
});

import "~/index.css";
import { render } from "../../../test/render";
import {
  createPanelTranslateCoordinator,
  type PanelTranslateOutcome,
} from "./panelTranslateCache.cn";
import {
  PanelTranslateButton,
  PanelTranslateStatus,
  usePanelTranslation,
} from "./PanelTranslateAction.cn";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function Harness({
  title,
  body,
  coordinator,
  transport,
}: {
  readonly title?: string;
  readonly body: string;
  readonly coordinator: ReturnType<typeof createPanelTranslateCoordinator>;
  readonly transport: (
    environmentId: EnvironmentId,
    input: { readonly body: string },
    signal: AbortSignal,
  ) => Promise<PanelTranslateOutcome>;
}) {
  const translation = usePanelTranslation({
    environmentId: EnvironmentId.make("env-1"),
    title,
    body,
    coordinator,
    transport,
  });
  return (
    <div>
      <PanelTranslateButton translation={translation} />
      <PanelTranslateStatus translation={translation} />
      {title !== undefined ? <h2>{translation.translatedTitle ?? title}</h2> : null}
      <p data-testid="body">{translation.translatedBody ?? body}</p>
    </div>
  );
}

function setup(settings: ServerSettings = DEFAULT_SERVER_SETTINGS) {
  state.settings = settings;
}

it("shows CLI notice during loading and silently cancels back to original", async () => {
  setup(DEFAULT_SERVER_SETTINGS);
  const coordinator = createPanelTranslateCoordinator();
  const pending = deferred<PanelTranslateOutcome>();
  const signals: Array<AbortSignal> = [];
  const transport = vi.fn((_env, _input, signal: AbortSignal) => {
    signals.push(signal);
    return pending.promise;
  });

  await using screen = await render(
    <Harness body="Original English comment" coordinator={coordinator} transport={transport} />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Translate" }));
  await expect
    .element(screen.getByText(/No HTTP text generator configured; translating via CLI/))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect.element(screen.getByTestId("body")).toHaveTextContent("Original English comment");

  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(signals[0]?.aborted).toBe(true);
  await expect.element(screen.getByRole("button", { name: "Translate" })).toBeVisible();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  pending.resolve({ ok: false, aborted: true });
});

it("displays translated text with truncation notice and hits cache when toggled back", async () => {
  const generatorId = ProviderInstanceId.make("tg-1");
  setup({
    ...DEFAULT_SERVER_SETTINGS,
    textGenerationModelSelection: { instanceId: generatorId, model: "qwen" },
    textGenerators: {
      [generatorId]: {
        kind: "openaiCompatible",
        label: "Qwen",
        baseUrl: "http://127.0.0.1:8000/v1",
        apiKey: "sk-test",
        enabled: true,
      },
    },
  });
  const coordinator = createPanelTranslateCoordinator();
  const pending = deferred<PanelTranslateOutcome>();
  const transport = vi.fn(() => pending.promise);

  await using screen = await render(
    <Harness
      title="English Title"
      body="English Body"
      coordinator={coordinator}
      transport={transport}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Translate" }));
  await expect
    .element(screen.getByText(/No HTTP text generator configured/))
    .not.toBeInTheDocument();

  pending.resolve({
    ok: true,
    result: {
      title: "中文标题",
      body: "中文正文",
      viaCli: false,
      truncated: true,
    },
  });

  await expect.element(screen.getByRole("heading", { name: "中文标题" })).toBeVisible();
  await expect.element(screen.getByTestId("body")).toHaveTextContent("中文正文");
  await expect
    .element(screen.getByText(/Content too long; only the first part was translated/))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Original" }));
  await expect.element(screen.getByRole("heading", { name: "English Title" })).toBeVisible();
  await expect.element(screen.getByTestId("body")).toHaveTextContent("English Body");

  await userEvent.click(screen.getByRole("button", { name: "Translate" }));
  await expect.element(screen.getByRole("heading", { name: "中文标题" })).toBeVisible();
  expect(transport).toHaveBeenCalledTimes(1);
});

it("preserves original text on error and supports retry and dismiss", async () => {
  setup(DEFAULT_SERVER_SETTINGS);
  const coordinator = createPanelTranslateCoordinator();
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, aborted: false, message: "Format validation failed" })
    .mockResolvedValueOnce({ ok: false, aborted: false, message: "Temporary network error" })
    .mockResolvedValueOnce({
      ok: true,
      result: { body: "重试成功译文", viaCli: true, truncated: false },
    });

  await using screen = await render(
    <Harness body="Keep me visible" coordinator={coordinator} transport={transport} />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Translate" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("Format validation failed")).toBeVisible();
  await expect.element(screen.getByTestId("body")).toHaveTextContent("Keep me visible");

  await userEvent.click(screen.getByRole("button", { name: "Dismiss translation error" }));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Translate" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("Temporary network error")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await expect.element(screen.getByTestId("body")).toHaveTextContent("重试成功译文");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
