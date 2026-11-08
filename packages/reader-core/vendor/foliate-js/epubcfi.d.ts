// Type surface for the vendored epubcfi.js (bookmarks on the current page, #42).
export declare const isCFI: RegExp;
/** Collapse a range CFI to its start (or end) point. */
export declare const collapse: (cfi: string, toEnd?: boolean) => string;
/** Order two CFIs: negative, zero or positive. */
export declare const compare: (a: string, b: string) => number;
