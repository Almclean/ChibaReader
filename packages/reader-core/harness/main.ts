// Harness entry: exposes `window.harness` so Playwright can drive reader-core identically
// in every engine. Open a book manually with `?book=/books/fixtures/basic.epub`.
import { Reader, type LayoutOptions, type Typography } from "../src/index";
import { inspectBook, revealFirstOffender, type InspectOptions } from "./inspect";
import { measure } from "./perf";
import { search as foliateSearch } from "../vendor/foliate-js/search.js";

const container = document.getElementById("reader")!;
let reader: Reader | null = null;
const errors: string[] = [];
// Chromium reports benign ResizeObserver loop notices as errors; they are not book failures.
const benign = /ResizeObserver loop/;
addEventListener("error", (e) => {
  if (!benign.test(String(e.message))) errors.push(String(e.message));
});
addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));

const harness = {
  errors,
  get reader() {
    return reader;
  },
  async open(
    url: string,
    opts: {
      layout?: Partial<LayoutOptions>;
      typography?: Partial<Typography>;
      startAt?: string | number;
      /** Insert soft hyphens even where the engine hyphenates natively (#20). */
      hyphenationFallback?: boolean;
      /** Enable touch mode (#watchTouch) for iOS tap/highlight tests. */
      touch?: boolean;
    } = {},
  ) {
    reader?.close();
    container.replaceChildren();
    reader = new Reader(container, opts.layout, opts.typography, {
      forceHyphenationFallback: opts.hyphenationFallback,
      touch: opts.touch,
    });
    const relocated = new Promise((r) => reader!.addEventListener("relocate", r, { once: true }));
    const info = await reader.open(url, opts.startAt);
    await relocated;
    return info;
  },
  /** foliate's string matcher, for testing match ranges directly (#41). Returns matched text,
   *  with "|" where a match crosses from one string to the next. */
  searchStrings(strs: string[], query: string, sensitivity: "base" | "accent" | "case" | "variant" = "base") {
    return [...foliateSearch(strs, query, { granularity: "grapheme", sensitivity })].map(
      ({ range: { startIndex, startOffset, endIndex, endOffset } }) =>
        startIndex === endIndex
          ? strs[startIndex].slice(startOffset, endOffset)
          : strs[startIndex].slice(startOffset) + "|" + strs[endIndex].slice(0, endOffset),
    );
  },
  /** Time page turns and re-pagination in the open book (#21). */
  perf(turns?: number) {
    if (!reader) throw new Error("no book open");
    return measure(reader, turns);
  },
  /** Move the open book to its first layout offender (report screenshots, #9). */
  revealOffender() {
    return reader ? revealFirstOffender(reader) : Promise.resolve(false);
  },
  /** Run layout invariants over a whole book (#8). Replaces any open reader. */
  inspect(url: string, opts?: InspectOptions) {
    reader?.close();
    reader = null;
    return inspectBook(container, url, errors, opts);
  },
};

declare global {
  interface Window {
    harness: typeof harness;
  }
}
window.harness = harness;

const book = new URLSearchParams(location.search).get("book");
if (book) harness.open(book);
