// Fit publisher layout to the column (#68). Kindle-to-EPUB conversions pull blocks outward with
// negative side margins (`margin-left: -7.8%`): an auto-width block then grows past the column,
// and `width: 100%` images inside it grow with it. Side margins below zero become 0 in the
// publisher's CSS (stylesheets, <style> blocks and style attributes) before it is parsed.
// Vertical margins, calc() and everything else are left alone.

const NUMBER = String.raw`-?(?:\d*\.)?\d+(?:[a-z%]+)?`;
const SIDE = /((?<![\w-])margin-(?:left|right|inline-start|inline-end)\s*:\s*)-(?:\d*\.)?\d+[a-z%]*/gi;
const SHORTHAND = /((?<![\w-])margin\s*:\s*)([^;}!"']+)/gi;
const IS_NUMBER = new RegExp(`^${NUMBER}$`, "i");

const zeroIfNegative = (v: string) => (IS_NUMBER.test(v) && v.startsWith("-") ? "0" : v);

/** Negative left/right margins in CSS declarations become 0. */
export function fitDeclarations(css: string): string {
  return css.replace(SIDE, "$10").replace(SHORTHAND, (whole, prefix: string, value: string) => {
    const trailing = value.match(/\s*$/)![0];
    const parts = value.trim().split(/\s+/);
    // Only plain lengths; leave calc(), var() and anything unusual as written.
    if (!parts.every((p) => IS_NUMBER.test(p) || p === "auto")) return whole;
    // Shorthand order: top, right, bottom, left. Right is the 2nd value; left is the 4th, or
    // the 2nd again when there are two or three values.
    const sides = parts.length === 4 ? [1, 3] : parts.length >= 2 ? [1] : [];
    for (const i of sides) parts[i] = zeroIfNegative(parts[i]);
    return prefix + parts.join(" ") + trailing;
  });
}

/** The same, inside a section's markup: <style> blocks and style attributes only (never text). */
export function fitMarkup(markup: string): string {
  return markup
    .replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_, open: string, css: string, close: string) => open + fitDeclarations(css) + close,
    )
    .replace(
      /(\sstyle\s*=\s*)(["'])([\s\S]*?)\2/gi,
      (_, attr: string, q: string, css: string) => attr + q + fitDeclarations(css) + q,
    );
}
