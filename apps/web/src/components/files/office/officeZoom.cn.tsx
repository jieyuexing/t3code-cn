import { useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import {
  createContext,
  use,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  Suspense,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "~/components/ui/button";
import { FileSurfaceAction, FileSurfaceLoading } from "../fileSurfaceChrome";
import { PDF_MAX_ZOOM, PDF_MIN_ZOOM, stepPdfZoom } from "../pdfLayout";
import type { PageSize } from "./OfficePages";

const PAGE_GUTTER = 24;
// The device-pixel budget PdfViewer paints a page within; beyond it a zoomed page trades sharpness for memory.
const MAX_RASTER_PIXELS = 8 * 1024 * 1024;

type ZoomCommands = { readonly step: (direction: 1 | -1) => void; readonly fit: () => void };
export type OfficeZoom = {
  /** `null` fits each page to the panel width, never past its own size. */
  readonly zoom: number | null;
  readonly setZoom: (zoom: number | null) => void;
  readonly commands: RefObject<ZoomCommands | null>;
};

const OfficeZoomContext = createContext<OfficeZoom | null>(null);

/** The viewer's lazy boundary, handing its zoom to the pages below. */
export function OfficeZoomSuspense(props: {
  readonly zoom: OfficeZoom;
  readonly children: ReactNode;
}) {
  return (
    <OfficeZoomContext value={props.zoom}>
      <Suspense fallback={<FileSurfaceLoading />}>{props.children}</Suspense>
    </OfficeZoomContext>
  );
}

/** Zoom for the document at `source`; another document opens at fit width. */
export function useOfficeZoom(source: string): OfficeZoom {
  const [state, setState] = useState<{ source: string; zoom: number | null }>({
    source,
    zoom: null,
  });
  const commands = useRef<ZoomCommands | null>(null);
  return {
    zoom: state.source === source ? state.zoom : null,
    setZoom: (zoom) => setState({ source, zoom }),
    commands,
  };
}

function officePageScale(viewportWidth: number, page: PageSize, zoom: number | null) {
  return zoom ?? Math.min(1, Math.max(0, viewportWidth - 2 * PAGE_GUTTER) / page.width);
}

/** Zoom for the pages of `OfficePages`: page scales, and the commands that keep the reader's place. */
export function useOfficePagesZoom(options: {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly rows: RefObject<Map<number, HTMLDivElement>>;
  readonly pages: readonly PageSize[];
  readonly width: number;
  readonly scrollToRow: (row: HTMLDivElement, page: PageSize, y: number) => void;
}) {
  const { scroller, rows, pages, width, scrollToRow } = options;
  const context = use(OfficeZoomContext);
  const zoom = context?.zoom ?? null;
  const scaleOf = (page: PageSize, viewportWidth = width) =>
    officePageScale(viewportWidth, page, zoom);
  const rasterScaleOf = (page: PageSize, viewportWidth: number) =>
    Math.min(
      scaleOf(page, viewportWidth),
      Math.sqrt(MAX_RASTER_PIXELS / (page.width * page.height)) / (window.devicePixelRatio || 1),
    );
  // Where the reader was, in page units of the page at the top of the view, until the new scale commits.
  const anchor = useRef<{ index: number; y: number }>(undefined);
  const change = (next: (scale: number) => number | null) => {
    const root = scroller.current;
    const top = [...rows.current]
      .sort(([a], [b]) => a - b)
      .find(([, row]) => row.offsetTop + row.offsetHeight > (root?.scrollTop ?? 0) + PAGE_GUTTER);
    const page = top && pages[top[0]];
    if (!context || !root || !top || !page) return;
    const scale = scaleOf(page);
    const value = next(scale);
    if (value === zoom) return;
    anchor.current = {
      index: top[0],
      y: (root.scrollTop + PAGE_GUTTER - top[1].offsetTop) / scale,
    };
    context.setZoom(value);
  };
  useImperativeHandle(context?.commands, () => ({
    step: (direction) => change((scale) => stepPdfZoom(scale, direction)),
    fit: () => {
      change(() => null);
      scroller.current?.scrollTo({ left: 0 });
    },
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll the DOM back to the reader's place once the zoomed page sizes have committed.
  useLayoutEffect(() => {
    const target = anchor.current;
    anchor.current = undefined;
    const row = target && rows.current.get(target.index);
    const page = target && pages[target.index];
    if (target && row && page) scrollToRow(row, page, target.y);
  });
  return { scaleOf, rasterScaleOf };
}

export function OfficeZoomControls(props: { readonly zoom: OfficeZoom }) {
  const gt = useGT();
  const { zoom, commands } = props.zoom;
  return (
    <div className="ml-auto flex shrink-0 items-center">
      <FileSurfaceAction
        label={gt`Zoom out`}
        disabled={zoom !== null && zoom <= PDF_MIN_ZOOM}
        focusableWhenDisabled
        onPress={() => commands.current?.step(-1)}
      >
        <MinusIcon className="size-3.5" />
      </FileSurfaceAction>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="shrink-0"
        aria-label={gt`Fit width`}
        onClick={() => commands.current?.fit()}
      >
        {zoom === null ? gt`Fit width` : `${Math.round(zoom * 100)}%`}
      </Button>
      <FileSurfaceAction
        label={gt`Zoom in`}
        disabled={zoom !== null && zoom >= PDF_MAX_ZOOM}
        focusableWhenDisabled
        onPress={() => commands.current?.step(1)}
      >
        <PlusIcon className="size-3.5" />
      </FileSurfaceAction>
    </div>
  );
}
