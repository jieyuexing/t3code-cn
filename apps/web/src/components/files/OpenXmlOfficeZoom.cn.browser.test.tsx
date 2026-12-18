// oxlint-disable t3code/no-mock-soup-in-tests -- fork(cn): written before upstream banned mocks (#53201); not in its legacy allowlist.
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";

// The PowerPoint engine starts a nested worker of its own that the browser test runner cannot
// load, so slides come from a stand-in that paints each slide at the density it is asked for.
const slideWorkers = vi.hoisted(() => new WeakSet<object>());
const RealWorker = globalThis.Worker;
vi.stubGlobal("Worker", function (url: string | URL, options?: WorkerOptions) {
  if (!String(url).includes("presentation.worker")) return new RealWorker(url, options);
  const stub = Object.assign(new EventTarget(), { terminate: () => {}, postMessage: () => {} });
  slideWorkers.add(stub);
  return stub;
});
vi.mock(import("./office/worker-rpc"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createWorkerClient: ((worker: Worker) => {
      if (!slideWorkers.has(worker)) return actual.createWorkerClient(worker);
      const slide = { width: 960, height: 540, hidden: false, notes: undefined };
      const paint = (density: number) => {
        const canvas = new OffscreenCanvas(
          Math.round(slide.width * density),
          Math.round(slide.height * density),
        );
        canvas.getContext("2d")!.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.transferToImageBitmap();
      };
      return {
        call: async (method: string, input: { density: number }) =>
          method === "open"
            ? [slide, slide, slide, slide, slide]
            : { kind: "painted", bitmap: paint(input.density), vectors: [] },
        close: () => worker.terminate(),
      };
    }) as typeof actual.createWorkerClient,
  };
});

import { AttachmentFilePreview } from "./AttachmentFilePreview";

const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeDocument = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

async function deck(titles: readonly string[]) {
  const { default: JSZip } = await import("jszip");
  const archive = new JSZip();
  const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const a = "http://schemas.openxmlformats.org/drawingml/2006/main";
  archive.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${titles.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}</Types>`,
  );
  archive.file(
    "_rels/.rels",
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${officeDocument}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  );
  archive.file(
    "ppt/presentation.xml",
    `<p:presentation xmlns:p="${p}" xmlns:r="${officeDocument}"><p:sldIdLst>${titles.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  archive.file(
    "ppt/_rels/presentation.xml.rels",
    `<Relationships xmlns="${relationships}">${titles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${officeDocument}/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>`,
  );
  titles.forEach((title, i) =>
    archive.file(
      `ppt/slides/slide${i + 1}.xml`,
      `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="10363200" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="4400"/><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    ),
  );
  return archive.generateAsync({ type: "blob" });
}

async function document() {
  const { default: JSZip } = await import("jszip");
  const archive = new JSZip();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  archive.file(
    "_rels/.rels",
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${officeDocument}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  archive.file(
    "word/document.xml",
    `<w:document xmlns:w="${w}"><w:body>${[
      '<w:hyperlink w:anchor="target"><w:r><w:t>Jump to the target row</w:t></w:r></w:hyperlink>',
      '<w:r><w:br w:type="page"/></w:r><w:r><w:t>Beta section</w:t></w:r>',
      '<w:r><w:br w:type="page"/></w:r><w:r><w:t>Gamma section</w:t></w:r>',
      ...Array.from({ length: 12 }, (_, i) => `<w:r><w:t>Filler line ${i + 1}</w:t></w:r>`),
      '<w:bookmarkStart w:id="0" w:name="target"/><w:r><w:t>Target row</w:t></w:r><w:bookmarkEnd w:id="0"/>',
    ]
      .map((runs) => `<w:p>${runs}</w:p>`)
      .join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
  );
  return archive.generateAsync({ type: "blob" });
}

async function preview(file: Blob, name: string) {
  return render(
    <div style={{ display: "flex", flexDirection: "column", width: 800, height: 600 }}>
      <AttachmentFilePreview
        name={name}
        mimeType="application/octet-stream"
        file={file}
        sizeBytes={file.size}
      />
    </div>,
  );
}

const pageWidth = (page: Element | null) => page?.getBoundingClientRect().width ?? 0;
const canvasWidth = (page: Element | null) => page?.querySelector("canvas")?.width ?? 0;

it("zooms slides in and out and returns to fit width without losing the current slide", async () => {
  await using screen = await preview(
    await deck(["One", "Two", "Three", "Four", "Five"]),
    "deck.pptx",
  );
  const slide = (number: number) =>
    screen.container.querySelector(`[role="group"][aria-label="Slide ${number}"]`);
  // The first Office preview in the file loads the lazy viewer chain and the preparation worker.
  await vi.waitFor(() => expect(slide(1)).not.toBeNull(), { timeout: 10_000 });
  const fit = screen.getByRole("button", { name: "Fit width" });
  await expect.element(fit).toHaveTextContent("Fit width");
  // 800px wide less the 24px gutters on each side, for a 960px slide.
  expect(pageWidth(slide(1))).toBeCloseTo(752, 0);
  await vi.waitFor(() => expect(canvasWidth(slide(1))).toBeGreaterThan(0));
  const fitRaster = canvasWidth(slide(1));

  await screen.getByRole("button", { name: "Next slide" }).click();
  await screen.getByRole("button", { name: "Next slide" }).click();
  await expect.element(screen.getByText("Slide 3 of 5")).toBeVisible();

  await screen.getByRole("button", { name: "Zoom in" }).click();
  await expect.element(fit).toHaveTextContent("103%");
  expect(pageWidth(slide(3))).toBeCloseTo(960 * (752 / 960 + 0.25), 0);
  await expect.element(screen.getByText("Slide 3 of 5")).toBeVisible();
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  const top = slide(3)!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  expect(Math.abs(top - 24)).toBeLessThan(2);
  await vi.waitFor(() => expect(canvasWidth(slide(3))).toBeGreaterThan(fitRaster));
  // A slide wider than the panel scrolls sideways instead of being cut off on the left.
  await screen.getByRole("button", { name: "Zoom in" }).click();
  await expect.element(fit).toHaveTextContent("128%");
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  expect(slide(3)!.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    scroller.getBoundingClientRect().left,
  );

  for (let step = 0; step < 4; step++)
    await screen.getByRole("button", { name: "Zoom out" }).click();
  await expect.element(fit).toHaveTextContent("28%");
  expect(pageWidth(slide(3))).toBeCloseTo(960 * (752 / 960 + 0.5 - 1), 0);
  await expect.element(screen.getByText("Slide 3 of 5")).toBeVisible();

  await fit.click();
  await expect.element(fit).toHaveTextContent("Fit width");
  expect(pageWidth(slide(3))).toBeCloseTo(752, 0);
  expect(scroller.scrollLeft).toBe(0);
  await expect.element(screen.getByText("Slide 3 of 5")).toBeVisible();
});

it("zooms Word pages, repaints them at the zoomed size and follows bookmarks to the zoomed place", async () => {
  await using screen = await preview(await document(), "notes.docx");
  const page = (number: number) =>
    screen.container.querySelector(`[role="group"][aria-label="Page ${number}"]`);
  // The Word engine compiles its WebAssembly in a fresh worker.
  await vi.waitFor(() => expect(canvasWidth(page(1))).toBeGreaterThan(0), { timeout: 10_000 });
  const fit = screen.getByRole("button", { name: "Fit width" });
  // A Letter page is 816px wide, so fit width shrinks it to the 752px the panel leaves.
  expect(pageWidth(page(1))).toBeCloseTo(752, 0);
  const fitRaster = canvasWidth(page(1));
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  // Where the view's top edge sits inside page 3, in unzoomed page pixels.
  const placeInPage3 = (scale: number) =>
    (scroller.getBoundingClientRect().top + 24 - page(3)!.getBoundingClientRect().top) / scale;
  const link = screen.getByRole("link", { name: "Jump to the target row" });
  await link.click();
  await vi.waitFor(() => expect(placeInPage3(752 / 816)).toBeGreaterThan(24));
  const target = placeInPage3(752 / 816);
  scroller.scrollTo({ top: 0 });

  await screen.getByRole("button", { name: "Zoom in" }).click();
  const zoomed = 752 / 816 + 0.25;
  await expect.element(fit).toHaveTextContent(`${Math.round(zoomed * 100)}%`);
  expect(pageWidth(page(1))).toBeCloseTo(816 * zoomed, 0);
  await vi.waitFor(() => expect(canvasWidth(page(1))).toBeGreaterThan(fitRaster));
  await link.click();
  await vi.waitFor(() => expect(Math.abs(placeInPage3(zoomed) - target)).toBeLessThan(1));
  scroller.scrollTo({ top: 0 });

  await screen.getByRole("button", { name: "Zoom out" }).click();
  await screen.getByRole("button", { name: "Zoom out" }).click();
  expect(pageWidth(page(1))).toBeCloseTo(816 * (752 / 816 - 0.25), 0);
  await vi.waitFor(() => expect(canvasWidth(page(1))).toBeLessThan(fitRaster));

  await fit.click();
  await expect.element(fit).toHaveTextContent("Fit width");
  expect(pageWidth(page(1))).toBeCloseTo(752, 0);
});
