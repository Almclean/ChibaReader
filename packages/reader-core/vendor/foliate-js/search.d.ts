// Type surface for the vendored search.js (used directly by the harness tests, #41).
export interface SearchRange {
  startIndex: number;
  startOffset: number;
  endIndex: number;
  endOffset: number;
}
export declare function search(
  strs: string[],
  query: string,
  options: { locales?: string; granularity?: "grapheme" | "word"; sensitivity?: "base" | "accent" | "case" | "variant" },
): Generator<{ range: SearchRange; excerpt: { pre: string; match: string; post: string } }>;
