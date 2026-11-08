// Performance measurements for the harness and the corpus runner (#21). Budgets live in
// tests/budgets.ts; this only measures.
import { defaultTypography, type Reader } from "../src/index";

const frame = () => new Promise((res) => requestAnimationFrame(() => res(undefined)));

export interface PerfSample {
  /** Each page turn's time, in ms: from the call until the new page is reported (non-animated). */
  turnMs: number[];
  /** Re-laying out the chapter after a font-size change, in ms. */
  repaginateMs: number;
}

/** Turn up to `turns` pages forward from the current position, timing each from the call to
 *  the new page being reported. foliate then holds a 100 ms turn lock, which isn't work, so it
 *  is awaited but not counted. */
export async function measureTurns(reader: Reader, turns = 10): Promise<number[]> {
  const times: number[] = [];
  for (let i = 0; i < turns; i++) {
    let reported = 0;
    const onRelocate = () => (reported ||= performance.now());
    reader.addEventListener("relocate", onRelocate);
    const t = performance.now();
    await reader.next();
    reader.removeEventListener("relocate", onRelocate);
    if (!reported) break; // The end of the book.
    times.push(reported - t);
  }
  return times;
}

/** Change the font size and time until the chapter has been laid out again and reported. */
export async function measureRepaginate(reader: Reader, timeoutMs = 5000): Promise<number> {
  const relocated = new Promise<void>((resolve) => {
    const done = () => {
      reader.removeEventListener("relocate", done);
      resolve();
    };
    reader.addEventListener("relocate", done);
    setTimeout(done, timeoutMs);
  });
  const t = performance.now();
  reader.setTypography({ fontSize: defaultTypography.fontSize + 2 });
  await relocated;
  await frame();
  const ms = performance.now() - t;
  reader.setTypography({ fontSize: defaultTypography.fontSize });
  await frame();
  return ms;
}

export async function measure(reader: Reader, turns = 10): Promise<PerfSample> {
  const turnMs = await measureTurns(reader, turns);
  const repaginateMs = await measureRepaginate(reader);
  return { turnMs: turnMs.map((ms) => Math.round(ms * 10) / 10), repaginateMs: Math.round(repaginateMs) };
}
