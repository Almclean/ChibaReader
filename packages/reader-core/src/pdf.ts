import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import * as CFI from "../vendor/foliate-js/epubcfi.js";
import type { FoliateTocItem } from "../vendor/foliate-js/view.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const RANGE_THRESHOLD = 2 * 1024 * 1024;

interface FileLike {
  size: number;
  name?: string;
  slice(start?: number, end?: number): Blob;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Range transport bridging foliate's RangeFile / File.slice to PDF.js incremental loading. */
class BlobRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  #file: FileLike;
  constructor(file: FileLike) {
    super(file.size, null, true);
    this.#file = file;
  }
  override requestDataRange(begin: number, end: number): void {
    this.#file
      .slice(begin, end)
      .arrayBuffer()
      .then((buf) => this.onDataRange(begin, new Uint8Array(buf)))
      .catch(() => this.onDataRange(begin, new Uint8Array(0)));
  }
}

interface PositionedRun {
  str: string;
  left: number;
  top: number;
  fontSize: number;
  scaleX: number;
  angle: number;
  newParagraph: boolean;
}

function extractRuns(items: TextItem[], viewport: ReturnType<PDFPageProxy["getViewport"]>): PositionedRun[] {
  const runs: PositionedRun[] = [];
  let prevBottom: number | null = null;
  for (const item of items) {
    if (!item.str) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const angle = Math.atan2(tx[1], tx[0]);
    const fontHeight = Math.hypot(tx[2], tx[3]) || item.height || 12;
    const fontSize = Math.max(4, fontHeight);
    const left = tx[4];
    const baselineY = tx[5];
    const top = baselineY - fontSize * 0.85;
    const newParagraph = prevBottom === null || Math.abs(baselineY - prevBottom) > fontSize * 1.35;
    prevBottom = baselineY;
    const width = Math.max(0, item.width * viewport.scale);
    // Estimate scaleX from character count & PDF width so selection rectangles track glyphs closely.
    const approx = Math.max(1, item.str.length * fontSize * 0.52);
    const scaleX = width > 0 ? Math.min(2.5, Math.max(0.4, width / approx)) : 1;
    runs.push({ str: item.str, left, top, fontSize, scaleX, angle, newParagraph });
  }
  return runs;
}

/**
 * Populate a `<div class="textLayer">` identically in both live iframe documents and search's
 * offscreen `createDocument()`, so CFIs produced by search and selection match 1-to-1.
 */
function populateTextLayer(layer: HTMLElement, doc: Document, runs: PositionedRun[], styled: boolean): void {
  let block: HTMLParagraphElement | null = null;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (!block || r.newParagraph) {
      block = doc.createElement("p");
      if (styled) {
        block.style.margin = "0";
        block.style.padding = "0";
      }
      layer.append(block);
    } else {
      block.append(doc.createTextNode(" "));
    }
    const span = doc.createElement("span");
    span.textContent = r.str;
    if (styled) {
      span.style.left = `${r.left.toFixed(2)}px`;
      span.style.top = `${r.top.toFixed(2)}px`;
      span.style.fontSize = `${r.fontSize.toFixed(2)}px`;
      const parts = [`scaleX(${r.scaleX.toFixed(3)})`];
      if (Math.abs(r.angle) > 0.005) parts.push(`rotate(${r.angle.toFixed(4)}rad)`);
      span.style.transform = parts.join(" ");
    }
    block.append(span);
  }
}

async function resolveOutline(
  pdf: PDFDocumentProxy,
  items: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>,
): Promise<FoliateTocItem[]> {
  if (!items?.length) return [];
  const out: FoliateTocItem[] = [];
  for (const item of items) {
    let href = "0";
    try {
      const dest = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
      if (Array.isArray(dest) && dest[0]) {
        const idx = await pdf.getPageIndex(dest[0]);
        href = String(idx);
      }
    } catch {
      // Malformed outline target: fall back to page 0.
    }
    const subitems = item.items?.length ? await resolveOutline(pdf, item.items) : [];
    out.push({ label: item.title, href, ...(subitems.length ? { subitems } : {}) });
  }
  return out;
}

export async function makePDF(file: FileLike) {
  const baseHref = typeof window !== "undefined" ? window.location.href : "http://localhost/";
  const cMapUrl = new URL("/pdfjs/cmaps/", baseHref).href;
  const standardFontDataUrl = new URL("/pdfjs/standard_fonts/", baseHref).href;
  const docOptions = {
    cMapUrl,
    cMapPacked: true,
    standardFontDataUrl,
    useSystemFonts: true,
    isEvalSupported: false,
  };
  const source =
    file.size > RANGE_THRESHOLD && typeof file.slice === "function"
      ? { ...docOptions, range: new BlobRangeTransport(file), length: file.size, disableStream: true }
      : { ...docOptions, data: new Uint8Array(await file.arrayBuffer()) };

  const pdf = await pdfjsLib.getDocument(source).promise;

  let metaInfo: Record<string, unknown> = {};
  try {
    const m = await pdf.getMetadata();
    metaInfo = (m?.info as Record<string, unknown>) ?? {};
  } catch {
    // Metadata optional.
  }

  const fallbackTitle =
    (file.name ?? "Untitled")
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.pdf$/i, "") || "Untitled";
  const metadata = {
    title: (typeof metaInfo.Title === "string" && metaInfo.Title.trim()) || fallbackTitle,
    author: (typeof metaInfo.Author === "string" && metaInfo.Author.trim()) || undefined,
    language: (typeof metaInfo.Language === "string" && metaInfo.Language.trim()) || undefined,
    description: (typeof metaInfo.Subject === "string" && metaInfo.Subject.trim()) || undefined,
  };
  const docLang = (metadata.language || (typeof navigator !== "undefined" ? navigator.language : "") || "en").replace(
    /[^\w-]/g,
    "",
  );

  let toc: FoliateTocItem[] = [];
  try {
    toc = await resolveOutline(pdf, await pdf.getOutline());
  } catch {
    // Outline optional.
  }

  const pageCache = new Map<number, PDFPageProxy>();
  const textCache = new Map<number, { runs: PositionedRun[]; width: number; height: number }>();
  const blobUrls = new Set<string>();
  const renderTasks = new WeakMap<HTMLCanvasElement, RenderTask>();

  async function getPage(index: number): Promise<PDFPageProxy> {
    let page = pageCache.get(index);
    if (!page) {
      page = await pdf.getPage(index + 1);
      pageCache.set(index, page);
    }
    return page;
  }

  async function getRuns(index: number) {
    let cached = textCache.get(index);
    if (!cached) {
      const page = await getPage(index);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const textItems = content.items.filter((x): x is TextItem => "str" in x);
      const runs = extractRuns(textItems, viewport);
      cached = { runs, width: viewport.width, height: viewport.height };
      textCache.set(index, cached);
    }
    return cached;
  }

  const sections = Array.from({ length: pdf.numPages }, (_, index) => {
    let currentUrl: string | null = null;
    let activeCanvas: HTMLCanvasElement | null = null;

    return {
      id: String(index),
      cfi: CFI.fake.fromIndex(index),
      size: 1000,
      linear: "yes",
      async load() {
        if (currentUrl) {
          URL.revokeObjectURL(currentUrl);
          blobUrls.delete(currentUrl);
        }
        const page = await getPage(index);
        const viewport = page.getViewport({ scale: 1 });
        const { runs } = await getRuns(index);
        let annotations: Record<string, unknown>[] = [];
        try {
          annotations = (await page.getAnnotations()) as Record<string, unknown>[];
        } catch {
          // Optional links.
        }

        const html = `<!doctype html><html lang="${docLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=${viewport.width}, height=${viewport.height}"><style>
html, body { margin: 0; padding: 0; overflow: hidden; background: #fff; }
.page { position: relative; width: ${viewport.width}px; height: ${viewport.height}px; }
canvas { display: block; width: 100%; height: 100%; }
.textLayer, .annotationLayer { position: absolute; left: 0; top: 0; width: ${viewport.width}px; height: ${viewport.height}px; transform-origin: 0 0; }
.textLayer { overflow: hidden; line-height: 1; user-select: text; -webkit-user-select: text; }
.textLayer span { position: absolute; color: transparent; white-space: pre; cursor: text; transform-origin: 0 0; }
.textLayer ::selection { background: rgba(56, 189, 248, 0.32); }
.annotationLayer { pointer-events: none; }
.annotationLayer a { position: absolute; display: block; pointer-events: auto; }
</style></head><body><div class="page"><canvas></canvas><div class="textLayer"></div><div class="annotationLayer"></div></div></body></html>`;

        currentUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
        blobUrls.add(currentUrl);

        let renderedScale = 0;
        let populated = false;

        return {
          src: currentUrl,
          onZoom: ({ doc, scale }: { doc: Document; scale: number }) => {
            if (!doc) return;
            const pageDiv = doc.querySelector<HTMLElement>(".page");
            const canvas = doc.querySelector<HTMLCanvasElement>("canvas");
            const textLayer = doc.querySelector<HTMLElement>(".textLayer");
            const annLayer = doc.querySelector<HTMLElement>(".annotationLayer");
            if (!pageDiv || !canvas || !textLayer || !annLayer) return;

            pageDiv.style.width = `${viewport.width * scale}px`;
            pageDiv.style.height = `${viewport.height * scale}px`;
            textLayer.style.transform = `scale(${scale})`;
            annLayer.style.transform = `scale(${scale})`;

            if (!populated) {
              populated = true;
              populateTextLayer(textLayer, doc, runs, true);
              for (const ann of annotations) {
                if (ann.subtype !== "Link" || !Array.isArray(ann.rect) || ann.rect.length !== 4) continue;
                try {
                  const [x1, y1, x2, y2] = ann.rect as [number, number, number, number];
                  const p1 = viewport.convertToViewportPoint(x1, y1);
                  const p2 = viewport.convertToViewportPoint(x2, y2);
                  const rect = pdfjsLib.Util.normalizeRect([p1[0], p1[1], p2[0], p2[1]]);
                  const a = doc.createElement("a");
                  a.style.left = `${rect[0]}px`;
                  a.style.top = `${rect[1]}px`;
                  a.style.width = `${Math.max(0, rect[2] - rect[0])}px`;
                  a.style.height = `${Math.max(0, rect[3] - rect[1])}px`;
                  if (typeof ann.url === "string") {
                    a.setAttribute("href", ann.url);
                  } else if (ann.dest) {
                    a.setAttribute("href", "#");
                    a.addEventListener("click", (e) => {
                      e.preventDefault();
                    });
                  } else {
                    continue;
                  }
                  annLayer.append(a);
                } catch {
                  // Ignore malformed link annotation so page rendering cannot abort.
                }
              }
            }

            if (Math.abs(renderedScale - scale) < 0.01) return;
            renderedScale = scale;
            activeCanvas = canvas;

            const prevTask = renderTasks.get(canvas);
            if (prevTask) {
              try {
                prevTask.cancel();
              } catch {
                // Ignore cancelled task error.
              }
            }

            const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
            const scaledVp = page.getViewport({ scale: scale * dpr });
            const targetW = Math.max(1, Math.floor(scaledVp.width));
            const targetH = Math.max(1, Math.floor(scaledVp.height));

            // Render in the host window.document where PDF.js registers embedded @font-face rules,
            // then blit the finished frame into the iframe canvas so cross-document font isolation
            // never drops embedded or math glyphs to tofu squares.
            const renderCanvas = window.document.createElement("canvas");
            renderCanvas.width = targetW;
            renderCanvas.height = targetH;
            const renderCtx = renderCanvas.getContext("2d");
            if (!renderCtx) return;

            const task = page.render({ canvasContext: renderCtx, canvas: renderCanvas, viewport: scaledVp });
            renderTasks.set(canvas, task);
            task.promise
              .then(() => {
                if (renderTasks.get(canvas) !== task) return;
                canvas.width = targetW;
                canvas.height = targetH;
                const outCtx = canvas.getContext("2d");
                outCtx?.drawImage(renderCanvas, 0, 0);
              })
              .catch(() => {})
              .finally(() => {
                renderCanvas.width = 0;
                renderCanvas.height = 0;
              });
          },
        };
      },
      async createDocument() {
        const { runs } = await getRuns(index);
        const doc = document.implementation.createHTMLDocument("");
        doc.documentElement.lang = docLang;
        const layer = doc.createElement("div");
        layer.className = "textLayer";
        doc.body.append(layer);
        populateTextLayer(layer, doc, runs, false);
        return doc;
      },
      unload() {
        if (activeCanvas) {
          const prevTask = renderTasks.get(activeCanvas);
          if (prevTask) {
            try {
              prevTask.cancel();
            } catch {
              // Ignore cancelled task error.
            }
          }
          activeCanvas = null;
        }
        if (currentUrl) {
          URL.revokeObjectURL(currentUrl);
          blobUrls.delete(currentUrl);
          currentUrl = null;
        }
      },
    };
  });

  const firstViewport = (await getPage(0)).getViewport({ scale: 1 });

  return {
    rendition: {
      layout: "pre-paginated",
      spread: "auto",
      viewport: { width: firstViewport.width, height: firstViewport.height },
    },
    dir: "ltr",
    metadata,
    toc,
    sections,
    isExternal: (uri: string) => /^https?:|^mailto:/i.test(uri),
    resolveHref(href: string) {
      const idx = Number.parseInt(href, 10);
      if (Number.isNaN(idx) || idx < 0 || idx >= pdf.numPages) return { index: 0 };
      return { index: idx };
    },
    splitTOCHref(href: string) {
      return [href, null];
    },
    getTOCFragment(doc: Document) {
      return doc.body;
    },
    destroy() {
      for (const s of sections) s.unload();
      for (const url of blobUrls) URL.revokeObjectURL(url);
      blobUrls.clear();
      pageCache.clear();
      textCache.clear();
      void pdf.destroy();
    },
  };
}
