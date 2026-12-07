// Viewers for files that are not text: PDF (pdf.js), PowerPoint .pptx
// (pptx-preview), Word .docx (docx-preview), legacy and OpenDocument office
// files (LibreOffice → PDF), CSV/TSV tables, and audio/video.
//
// They all scroll in one element and hand it to useViewport, so scroll, zoom,
// fit and their gestures work exactly as in the code viewer. Paged documents
// also claim "next/previous hunk" (] and [) to step a page or slide at a time.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { basename, extname } from "@/lib/path";
import { useCommand } from "@/modules/commands/useCommand";
import { useSettings } from "@/modules/settings/store";
import type { Tab } from "@/modules/tabs/store";
import { useBinary, useConvertedPdf, useFile } from "./content";
import { Centered } from "./FileViewer";
import { parseDelimited } from "./kinds";
import { useViewport } from "./useViewport";
import { ViewerToolbar } from "./ViewerToolbar";

/** Widest a page is drawn at zoom 1, in CSS px. */
const PAGE_WIDTH = 1000;

/** Scroller + viewport commands + page stepping, shared by every document view. */
function useDocScroller(tab: Tab, pageSelector?: string) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const getScroller = useCallback(() => scroller, [scroller]);
  useViewport({ tab, getScroller });
  const smooth = useSettings((s) => s.smoothScroll);

  const step = (dir: 1 | -1) => {
    if (!scroller || !pageSelector) return;
    const pages = Array.from(scroller.querySelectorAll<HTMLElement>(pageSelector));
    if (!pages.length) return;
    const top = scroller.getBoundingClientRect().top;
    const offsets = pages.map((p) => p.getBoundingClientRect().top - top);
    // The page whose top is nearest the viewport top counts as current.
    const current = offsets.reduce((best, o, i) => (Math.abs(o) < Math.abs(offsets[best]) ? i : best), 0);
    const target = pages[Math.max(0, Math.min(pages.length - 1, current + dir))];
    scroller.scrollTo({
      top: scroller.scrollTop + target.getBoundingClientRect().top - top - 16,
      behavior: smooth ? "smooth" : "auto",
    });
  };
  useCommand("diff.nextHunk", () => step(1), !!pageSelector);
  useCommand("diff.prevHunk", () => step(-1), !!pageSelector);

  return setScroller;
}

function Shell({ tab, children }: { tab: Tab; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerToolbar tab={tab} />
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}

const scrollClass = "nexis-scrollbar absolute inset-0 overflow-auto";

// ── PDF ──────────────────────────────────────────────────────────────────

let pdfjs: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  pdfjs ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(
    ([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    },
  );
  return pdfjs;
}

export function PdfViewer({ tab, path }: { tab: Tab; path: string }) {
  const res = useBinary(path);
  if (res.status === "loading") return <Centered spin label="Loading…" />;
  if (res.status === "error") return <Centered label={res.error} />;
  return <PdfPages tab={tab} data={res.data} />;
}

/** .ppt, .doc, .odp, … : LibreOffice converts, then the PDF viewer shows it. */
export function ConvertedViewer({ tab, path }: { tab: Tab; path: string }) {
  const pdf = useConvertedPdf(path);
  const bytes = useBinary(pdf.status === "ready" ? pdf.data : null);
  if (pdf.status === "loading") return <Centered spin label={`Converting ${basename(path)} with LibreOffice…`} />;
  if (pdf.status === "error") return <Centered label={pdf.error} />;
  if (bytes.status === "loading") return <Centered spin label="Loading…" />;
  if (bytes.status === "error") return <Centered label={bytes.error} />;
  return <PdfPages tab={tab} data={bytes.data} />;
}

function PdfPages({ tab, data }: { tab: Tab; data: ArrayBuffer }) {
  const setScroller = useDocScroller(tab, "[data-page]");
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [error, setError] = useState<string>();
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);

  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | undefined;
    setDoc(undefined);
    setError(undefined);
    void loadPdfjs()
      .then((lib) => {
        // pdf.js transfers the buffer to its worker; keep the cached copy intact.
        const t = lib.getDocument({ data: new Uint8Array(data.slice(0)) });
        task = t;
        return t.promise;
      })
      .then(async (d) => {
        const out = [];
        for (let i = 1; i <= d.numPages; i++) {
          const v = (await d.getPage(i)).getViewport({ scale: 1 });
          out.push({ w: v.width, h: v.height });
        }
        if (cancelled) return;
        setSizes(out);
        setDoc(d);
      })
      .catch((e) => !cancelled && setError(String(e?.message ?? e)));
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [data]);

  if (error) return <Centered label={`Could not open this PDF: ${error}`} />;
  if (!doc) return <Centered spin label="Rendering…" />;
  return (
    <Shell tab={tab}>
      <div ref={setScroller} className={scrollClass}>
        <div className="flex flex-col items-center gap-6 px-8 py-8">
          {sizes.map((s, i) => (
            <PdfPage key={i} doc={doc} index={i + 1} size={s} />
          ))}
        </div>
      </div>
    </Shell>
  );
}

function PdfPage({ doc, index, size }: { doc: PDFDocumentProxy; index: number; size: { w: number; h: number } }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [cssWidth, setCssWidth] = useState(0);

  // Render only near the viewport, and re-render when the drawn width changes (zoom, resize).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "100% 0px" });
    const ro = new ResizeObserver(([e]) => setCssWidth(Math.round(e.contentRect.width)));
    io.observe(el);
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!visible || !cssWidth || !canvas.current) return;
    let task: { cancel: () => void; promise: Promise<void> } | undefined;
    let cancelled = false;
    void doc.getPage(index).then((page) => {
      if (cancelled || !canvas.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const viewport = page.getViewport({ scale: (cssWidth / size.w) * dpr });
      const c = canvas.current;
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      task = page.render({ canvas: c, viewport });
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, index, visible, cssWidth, size.w]);

  return (
    <div
      ref={box}
      data-page={index}
      className="relative overflow-hidden rounded-md bg-white shadow-sm ring-1 ring-border"
      style={{
        width: `calc(min(100%, ${PAGE_WIDTH}px * var(--lens-zoom)))`,
        maxWidth: "none",
        aspectRatio: `${size.w} / ${size.h}`,
      }}
    >
      <canvas ref={canvas} className="block h-full w-full" />
    </div>
  );
}

// ── PowerPoint (.pptx) ───────────────────────────────────────────────────

/**
 * pptx-preview sizes each text box from the slide's stored width and ignores
 * `wrap="none"`. When the substitute font is a few pixels wider than the one
 * PowerPoint measured with, a one-line title breaks onto two lines and overlaps
 * the text below. Keep a paragraph on one line when it misses fitting by a
 * small margin; paragraphs that genuinely need several lines still wrap.
 */
const NEAR_MISS = 1.15;

function unwrapNearMisses(root: HTMLElement) {
  for (const p of root.querySelectorAll<HTMLElement>(".text-wrapper p")) {
    const box = p.closest<HTMLElement>(".text-wrapper")?.clientWidth ?? 0;
    if (!box) continue;
    const wrapped = p.getBoundingClientRect().height;
    p.style.whiteSpace = "nowrap";
    const oneLine = p.getBoundingClientRect().height;
    // Already a single line, or too long to be a measurement error: leave it.
    if (oneLine >= wrapped || p.scrollWidth > box * NEAR_MISS) p.style.whiteSpace = "";
  }
}

export function PptxViewer({ tab, path }: { tab: Tab; path: string }) {
  const res = useBinary(path);
  const setScroller = useDocScroller(tab, ".pptx-preview-slide-wrapper");
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [rendering, setRendering] = useState(true);

  useEffect(() => {
    if (res.status !== "ready" || !host.current) return;
    const el = host.current;
    let cancelled = false;
    let previewer: { destroy: () => void } | undefined;
    setRendering(true);
    setError(undefined);
    void import("pptx-preview")
      .then(async ({ init }) => {
        if (cancelled) return;
        el.replaceChildren();
        // Slides are laid out at a fixed width: fit the pane at zoom 1, then CSS zoom scales them.
        const avail = (el.closest(".overflow-auto")?.clientWidth ?? PAGE_WIDTH) - 64;
        const width = Math.max(320, Math.min(PAGE_WIDTH, avail));
        const p = init(el, { width, height: (width * 9) / 16, mode: "list" });
        previewer = p;
        await p.preview(res.data.slice(0));
        if (!cancelled) unwrapNearMisses(el);
      })
      .catch((e) => !cancelled && setError(String(e?.message ?? e)))
      .finally(() => !cancelled && setRendering(false));
    return () => {
      cancelled = true;
      previewer?.destroy();
      el.replaceChildren();
    };
  }, [res]);

  if (res.status === "loading") return <Centered spin label="Loading…" />;
  if (res.status === "error") return <Centered label={res.error} />;
  return (
    <Shell tab={tab}>
      {error && <Centered label={`Could not read this deck: ${error}`} />}
      <div ref={setScroller} className={scrollClass} hidden={!!error}>
        {rendering && <Centered spin label="Rendering slides…" />}
        <div className="px-8 py-8">
          {/* CSS zoom reflows, so useViewport's scroll anchoring still holds. */}
          <div ref={host} className="lens-pptx mx-auto w-fit" style={{ zoom: "var(--lens-zoom)" }} />
        </div>
      </div>
    </Shell>
  );
}

// ── Word (.docx) ─────────────────────────────────────────────────────────

export function DocxViewer({ tab, path }: { tab: Tab; path: string }) {
  const res = useBinary(path);
  const setScroller = useDocScroller(tab, "section.docx");
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (res.status !== "ready" || !host.current) return;
    const el = host.current;
    let cancelled = false;
    setError(undefined);
    void import("docx-preview")
      .then(({ renderAsync }) =>
        cancelled ? undefined : renderAsync(res.data.slice(0), el, undefined, { inWrapper: true, ignoreLastRenderedPageBreak: false }),
      )
      .catch((e) => !cancelled && setError(String(e?.message ?? e)));
    return () => {
      cancelled = true;
      el.replaceChildren();
    };
  }, [res]);

  if (res.status === "loading") return <Centered spin label="Loading…" />;
  if (res.status === "error") return <Centered label={res.error} />;
  return (
    <Shell tab={tab}>
      {error && <Centered label={`Could not read this document: ${error}`} />}
      <div ref={setScroller} className={scrollClass} hidden={!!error}>
        <div ref={host} className="lens-docx" style={{ zoom: "var(--lens-zoom)" }} />
      </div>
    </Shell>
  );
}

// ── CSV / TSV ────────────────────────────────────────────────────────────

const MAX_ROWS = 5000;

export function TableViewer({ tab, path }: { tab: Tab; path: string }) {
  const res = useFile(path);
  const setScroller = useDocScroller(tab);
  const rows = useMemo(
    () => (res.status === "ready" ? parseDelimited(res.data.content, extname(path) === "tsv" ? "\t" : ",") : []),
    [res, path],
  );
  if (res.status === "loading") return <Centered spin label="Loading…" />;
  if (res.status === "error") return <Centered label={res.error} />;
  const [head = [], ...body] = rows;
  return (
    <Shell tab={tab}>
      <div ref={setScroller} className={scrollClass}>
        <table
          className="m-6 border-separate border-spacing-0 font-mono tabular-nums"
          style={{ fontSize: "calc(var(--lens-font-size, 14px) * var(--lens-zoom))" }}
        >
          <thead className="sticky top-0 z-10">
            <tr>
              {head.map((h, i) => (
                <th key={i} className="border-b border-border bg-muted px-3 py-1.5 text-left font-medium whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.slice(0, MAX_ROWS).map((r, i) => (
              <tr key={i} className="even:bg-muted/40">
                {r.map((c, j) => (
                  <td key={j} className="border-b border-border/50 px-3 py-1 whitespace-nowrap">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {body.length > MAX_ROWS && (
          <p className="mx-6 mb-6 text-xs text-muted-foreground">
            Showing the first {MAX_ROWS.toLocaleString()} of {body.length.toLocaleString()} rows.
          </p>
        )}
      </div>
    </Shell>
  );
}

// ── Audio / video ────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac", aac: "audio/aac",
};

export function MediaViewer({ tab, path, kind }: { tab: Tab; path: string; kind: "video" | "audio" }) {
  const res = useBinary(path);
  const setScroller = useDocScroller(tab);
  const url = useMemo(
    () => (res.status === "ready" ? URL.createObjectURL(new Blob([res.data], { type: MIME[extname(path)] })) : undefined),
    [res, path],
  );
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  if (res.status === "loading") return <Centered spin label="Loading…" />;
  if (res.status === "error") return <Centered label={res.error} />;
  return (
    <Shell tab={tab}>
      <div ref={setScroller} className={`${scrollClass} grid place-items-center p-8`}>
        {kind === "video" ? (
          <video
            src={url}
            controls
            className="rounded-md shadow-sm"
            style={{ width: `calc(min(100%, ${PAGE_WIDTH}px) * var(--lens-zoom))`, maxWidth: "none" }}
          />
        ) : (
          <audio src={url} controls className="w-full max-w-xl" />
        )}
      </div>
    </Shell>
  );
}
