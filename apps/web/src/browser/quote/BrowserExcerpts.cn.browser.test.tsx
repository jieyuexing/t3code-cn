import type {
  BrowserExcerptListResult,
  BrowserExcerptPrepareResult,
  BrowserExcerptRange,
  BrowserExcerptReadResult,
  DesktopBrowserExcerptsBridge,
  BrowserExcerptSaveInput,
} from "@t3tools/contracts/browserExcerpts.cn";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ToastProvider } from "~/components/ui/toast";
import "~/index.css";
import { render } from "../../../test/render";
import { BrowserExcerptsMenu } from "./BrowserExcerpts.cn";

const original = {
  key: "one",
  title: "A synthetic source",
  url: "https://example.invalid/story?id=1",
  savedAt: "2026-12-29T04:05:06Z",
  text: "A selected sentence from the source.",
};
const local = {
  ...original,
  key: "two",
  title: "A local-only excerpt",
  text: null,
};

const token = "ae00197c-ad17-4af4-b56e-9c2e1ea96492";
const prepare = vi.fn(async (): Promise<BrowserExcerptPrepareResult> => ({
  ok: true,
  token,
  title: original.title,
  url: original.url,
  text: original.text,
}));

function bridgeFor(overrides: Partial<DesktopBrowserExcerptsBridge>): DesktopBrowserExcerptsBridge {
  return {
    prepare,
    cancel: async () => undefined,
    save: async () => ({ ok: false, code: "failed" }),
    list: async () => ({ ok: false, code: "failed" }),
    readForQuote: async () => ({ ok: true, excerpt: original }),
    ...overrides,
  };
}

async function capture(name: string) {
  const evidence = import.meta.env.VITE_BROWSER_EXCERPT_EVIDENCE;
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}

describe("saved excerpts in the browser", () => {
  it("saves only on confirmation, remounts history, opens the source, and quotes only on request", async () => {
    if (import.meta.env.VITE_BROWSER_EXCERPT_EVIDENCE) await page.viewport(1100, 760);
    const open = vi.fn(async () => true);
    const quote = vi.fn();
    const list = vi.fn(async (): Promise<BrowserExcerptListResult> => ({
      ok: true,
      excerpts: [original, local],
    }));
    const save = vi.fn(
      async ({ privacy }: BrowserExcerptSaveInput) =>
        ({ ok: true, privacy, status: "saved" }) as const,
    );
    const ui = (
      <ToastProvider>
        <BrowserExcerptsMenu
          bridge={bridgeFor({ save, list })}
          readGuest={() => ({ guestId: 9, pageUrl: original.url })}
          saveDisabled={false}
          disabled={false}
          onOpenSource={open}
          onQuote={quote}
        />
      </ToastProvider>
    );
    {
      await using screen = await render(ui, { locale: "en" });
      await screen.getByRole("button", { name: "Browser excerpts" }).click();
      await page.getByRole("menuitem", { name: "Save selection…" }).click();
      await expect.element(page.getByRole("radio", { name: /Local only/ })).toBeChecked();
      await expect.element(page.getByText(original.text)).toBeVisible();
      await expect.element(page.getByText(original.url)).toBeVisible();
      await expect
        .element(
          page.getByText(
            "When global and Web reading are enabled, the excerpt history and other authorized callers can read and quote this text. Reads are recorded in the audit log.",
          ),
        )
        .toBeVisible();
      expect(save).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      await capture("01-save-privacy");
      await page.getByRole("radio", { name: /Allow controlled reading/ }).click();
      await page.getByRole("button", { name: "Save selection", exact: true }).click();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(save).toHaveBeenCalledExactlyOnceWith({
        guestId: 9,
        pageUrl: original.url,
        token,
        privacy: "private",
      });
      expect(quote).not.toHaveBeenCalled();
    }
    await using screen = await render(ui, { locale: "en" });
    const showHistory = async () => {
      await screen.getByRole("button", { name: "Browser excerpts" }).click();
      await page.getByRole("menuitem", { name: "Saved excerpts" }).click();
    };
    await showHistory();
    await expect.element(page.getByText(original.text)).toBeVisible();
    await expect
      .element(page.getByText("Title and address only. The original text is unavailable."))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Quote in a draft" }).all()).toHaveLength(1);
    expect(quote).not.toHaveBeenCalled();
    await capture("02-saved-excerpts");
    await page.getByRole("button", { name: "Open source" }).first().click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(open).toHaveBeenCalledExactlyOnceWith(original.url);
    await showHistory();
    await page.getByRole("button", { name: "Quote in a draft" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(quote).toHaveBeenCalledExactlyOnceWith(original);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("does not save another page after tab switching and displays a denied-history result", async () => {
    if (import.meta.env.VITE_BROWSER_EXCERPT_EVIDENCE) await page.viewport(1100, 760);
    let guest = { guestId: 9, pageUrl: original.url };
    const save = vi.fn();
    const list = vi.fn(async (): Promise<BrowserExcerptListResult> => ({
      ok: false,
      code: "read_denied",
    }));
    await using screen = await render(
      <BrowserExcerptsMenu
        bridge={bridgeFor({ save, list })}
        readGuest={() => guest}
        saveDisabled={false}
        disabled={false}
        onOpenSource={async () => false}
        onQuote={vi.fn()}
      />,
      { locale: "en" },
    );
    await screen.getByRole("button", { name: "Browser excerpts" }).click();
    await page.getByRole("menuitem", { name: "Save selection…" }).click();
    await expect.element(page.getByText(original.text)).toBeVisible();
    guest = { guestId: 10, pageUrl: "https://example.invalid/another" };
    await page.getByRole("button", { name: "Save selection", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The page changed. Select the text again before saving.");
    expect(save).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Cancel" }).click();
    await screen.getByRole("button", { name: "Browser excerpts" }).click();
    await page.getByRole("menuitem", { name: "Saved excerpts" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Excerpt history is unavailable. Reading requires global and Web reading permission and an audit entry.",
      );
    await capture("03-history-denied");
  });

  it("cancels a preview that arrives after dismissal and rejects a changed selection", async () => {
    const pending = Promise.withResolvers<BrowserExcerptPrepareResult>();
    const cancel = vi.fn(async () => undefined);
    const save = vi.fn(async () => ({ ok: false, code: "selection_changed" }) as const);
    const prepareAgain = vi.fn().mockReturnValueOnce(pending.promise).mockImplementation(prepare);
    await using screen = await render(
      <BrowserExcerptsMenu
        bridge={bridgeFor({ prepare: prepareAgain, cancel, save })}
        readGuest={() => ({ guestId: 9, pageUrl: original.url })}
        saveDisabled={false}
        disabled={false}
        onOpenSource={async () => false}
        onQuote={vi.fn()}
      />,
      { locale: "en" },
    );
    const openSave = async () => {
      await screen.getByRole("button", { name: "Browser excerpts" }).click();
      await page.getByRole("menuitem", { name: "Save selection…" }).click();
    };
    await openSave();
    await expect
      .element(page.getByRole("button", { name: "Save selection", exact: true }))
      .toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();
    pending.resolve(await prepare());
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(cancel).toHaveBeenCalledWith({ token });

    await openSave();
    await expect.element(page.getByText(original.text)).toBeVisible();
    await page.getByRole("button", { name: "Save selection", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The selection changed. Select the text again before saving.");
    await expect
      .element(page.getByRole("button", { name: "Save selection", exact: true }))
      .toBeDisabled();
  });

  it("returns to the full history from an empty minute, even after clearing the date field", async () => {
    const list = vi.fn(async (range?: BrowserExcerptRange): Promise<BrowserExcerptListResult> => ({
      ok: true,
      excerpts: range ? [] : [original],
    }));
    await using screen = await render(
      <BrowserExcerptsMenu
        bridge={bridgeFor({ list })}
        readGuest={() => null}
        saveDisabled
        disabled={false}
        onOpenSource={async () => false}
        onQuote={vi.fn()}
      />,
      { locale: "en" },
    );
    await screen.getByRole("button", { name: "Browser excerpts" }).click();
    await page.getByRole("menuitem", { name: "Saved excerpts" }).click();
    await expect.element(page.getByText(original.text)).toBeVisible();
    const date = page.getByLabelText("Date", { exact: true });
    const time = page.getByLabelText("Time (optional)");
    await date.fill("2026-12-27");
    await time.fill("01:02");
    await page.getByRole("button", { name: "Find excerpts" }).click();
    await expect.element(page.getByText("No excerpts in this time range.")).toBeVisible();
    await date.fill("");
    const showAll = page.getByRole("button", { name: "Show all" });
    await expect.element(showAll).toBeEnabled();
    await capture("06-show-all");
    await showAll.click();
    await expect.element(page.getByText(original.text)).toBeVisible();
    await expect.element(date).toHaveValue("");
    await expect.element(time).toHaveValue("");
    expect(list.mock.lastCall?.[0]).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(3);
    expect(document.body.textContent).not.toContain("(end excluded)");
  });

  it("narrows oversized history by date and minute, then refuses a quote after permission is revoked", async () => {
    if (import.meta.env.VITE_BROWSER_EXCERPT_EVIDENCE) await page.viewport(1100, 760);
    const list = vi.fn(async (range?: BrowserExcerptRange): Promise<BrowserExcerptListResult> =>
      range ? { ok: true, excerpts: [original, local] } : { ok: false, code: "output_limit" },
    );
    const readForQuote = vi.fn(async (): Promise<BrowserExcerptReadResult> => ({
      ok: false,
      code: "read_denied",
    }));
    const quote = vi.fn();
    await using screen = await render(
      <BrowserExcerptsMenu
        bridge={bridgeFor({ list, readForQuote })}
        readGuest={() => null}
        saveDisabled
        disabled={false}
        onOpenSource={async () => false}
        onQuote={quote}
      />,
      { locale: "en" },
    );
    await screen.getByRole("button", { name: "Browser excerpts" }).click();
    await page.getByRole("menuitem", { name: "Saved excerpts" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The full history is too large to open. Choose a date to search one day.");
    await capture("04-history-overflow");
    await page.getByLabelText("Date", { exact: true }).fill("2026-12-29");
    await page.getByRole("button", { name: "Find excerpts" }).click();
    await expect.element(page.getByText(original.text)).toBeVisible();
    await page.getByLabelText("Time (optional)").fill("01:02");
    await page.getByRole("button", { name: "Find excerpts" }).click();
    await expect.element(page.getByText(original.text)).toBeVisible();
    const range = list.mock.lastCall?.[0];
    expect(range).toBeDefined();
    if (!range) throw new Error("missing range");
    expect(Date.parse(range.to) - Date.parse(range.from)).toBe(60_000);
    expect(screen.container.ownerDocument.body.textContent).toContain("(end excluded)");
    await capture("05-history-minute");
    await page.getByRole("button", { name: "Quote in a draft" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Excerpt history is unavailable. Reading requires global and Web reading permission and an audit entry.",
      );
    await expect.element(page.getByText(original.text)).not.toBeInTheDocument();
    expect(readForQuote).toHaveBeenCalledExactlyOnceWith({
      key: original.key,
      savedAt: original.savedAt,
    });
    expect(quote).not.toHaveBeenCalled();
  });
});
