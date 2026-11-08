// Quote cards (#47): a highlight drawn as a themed image in the current palette, with the
// Neon Archive frame brackets, ready to copy or save as PNG.
import type { ChromePalette, PagePalette } from "./theme/palettes.ts";

export interface CardContent {
  text: string;
  title: string;
  author: string | null;
}

const W = 1080;
const PAD = 96;

/** Wrap text to lines that fit `width` with the context's current font. */
export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\n+/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > width && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Draw a quote card; returns the canvas (height fits the text). */
export function drawCard(
  content: CardContent,
  chrome: ChromePalette,
  page: PagePalette,
  canvas: HTMLCanvasElement = document.createElement("canvas"),
): HTMLCanvasElement {
  const ctx = canvas.getContext("2d")!;
  // Long quotes get a smaller size so cards stay readable.
  const size = content.text.length > 420 ? 38 : content.text.length > 200 ? 44 : 54;
  ctx.font = `${size}px "Literata Variable", Georgia, serif`;
  const lines = wrap(ctx, `“${content.text.trim()}”`, W - PAD * 2);
  const lineHeight = size * 1.42;
  const H = Math.max(560, PAD * 2 + lines.length * lineHeight + 180);
  canvas.width = W;
  canvas.height = H;

  // Chrome surround, then the calm page panel.
  ctx.fillStyle = chrome.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = page.page;
  ctx.beginPath();
  ctx.roundRect(36, 36, W - 72, H - 72, 18);
  ctx.fill();
  ctx.strokeStyle = chrome.accentB;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Frame brackets.
  ctx.strokeStyle = chrome.accentB;
  ctx.lineWidth = 4;
  const b = 34;
  const corners: [number, number, number, number][] = [
    [64, 64, 1, 1],
    [W - 64, 64, -1, 1],
    [64, H - 64, 1, -1],
    [W - 64, H - 64, -1, -1],
  ];
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y + b * dy);
    ctx.lineTo(x, y);
    ctx.lineTo(x + b * dx, y);
    ctx.stroke();
  }

  // The quote.
  ctx.fillStyle = page.ink;
  ctx.font = `${size}px "Literata Variable", Georgia, serif`;
  ctx.textBaseline = "top";
  lines.forEach((l, i) => ctx.fillText(l, PAD, PAD + 20 + i * lineHeight));

  // Glowing rule and attribution.
  const y = H - PAD - 46;
  ctx.shadowColor = chrome.glow;
  ctx.shadowBlur = 14;
  ctx.fillStyle = chrome.accent;
  ctx.fillRect(PAD, y, 120, 3);
  ctx.shadowBlur = 0;
  ctx.fillStyle = page.mutedInk;
  ctx.font = `600 26px "Literata Variable", Georgia, serif`;
  ctx.fillText(content.title, PAD, y + 22, W - PAD * 2);
  if (content.author) {
    ctx.font = `20px "JetBrains Mono Variable", ui-monospace, monospace`;
    ctx.fillText(content.author.toUpperCase(), PAD, y + 58, W - PAD * 2);
  }
  ctx.font = `16px "JetBrains Mono Variable", ui-monospace, monospace`;
  ctx.fillStyle = chrome.accent;
  ctx.textAlign = "right";
  ctx.fillText("CHIBAREADER", W - PAD, y + 62);
  return canvas;
}

export const cardPng = (canvas: HTMLCanvasElement) =>
  new Promise<Uint8Array>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? blob.arrayBuffer().then((b) => resolve(new Uint8Array(b))) : reject(new Error("no image"))),
      "image/png",
    ),
  );
