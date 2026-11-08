import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
  // A stand-in for the OS voices: records each utterance and "speaks" it in a few milliseconds.
  await page.evaluate(() => {
    const spoken: { text: string; section: number }[] = [];
    let cancel: (() => void) | null = null;
    const engine = {
      speak(text: string) {
        spoken.push({ text, section: window.harness.reader!.contents()[0]?.sectionIndex ?? -1 });
        return new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 4);
          cancel = () => {
            clearTimeout(t);
            resolve();
          };
        });
      },
      stop() {
        cancel?.();
      },
    };
    Object.assign(window, { speech: { engine, spoken } });
  });
});

declare global {
  interface Window {
    speech: {
      engine: { speak(text: string): Promise<void>; stop(): void };
      spoken: { text: string; section: number }[];
    };
  }
}

const spokenAtLeast = (page: Page, n: number) =>
  page.waitForFunction((n) => window.speech.spoken.length >= n, n, { timeout: 15_000 });

test("reads the page aloud sentence by sentence, turning pages as it goes (#52)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false } });
  const start = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const states: string[] = [];
    reader.addEventListener("readaloud", (e) => states.push((e as CustomEvent).detail.state));
    Object.assign(window, { states });
    const firstParagraph = reader
      .contents()[0]
      .doc.querySelector("p")!
      .textContent!.replaceAll("­", "")
      .replace(/\s+/g, " ")
      .trim();
    await reader.readAloud(window.speech.engine);
    return { firstParagraph, page: reader.location!.page!.current };
  });
  await spokenAtLeast(page, 3);
  const first = await page.evaluate(() => window.speech.spoken.slice(0, 3).map((s) => s.text));
  // The first paragraph is spoken in pieces (sentences), in order.
  // The heading, then the first paragraph in pieces (sentences), in order.
  expect(first[0]).toBe("Chapter 1");
  expect(start.firstParagraph.startsWith(`${first[1]} ${first[2]}`)).toBe(true);
  // Following along: the page turns by itself.
  await page.waitForFunction((p) => window.harness.reader!.location!.page!.current > p, start.page, {
    timeout: 15_000,
  });
  const r = await page.evaluate(() => {
    const reader = window.harness.reader!;
    reader.stopReading();
    return { state: reader.readAloudState, states: (window as unknown as { states: string[] }).states };
  });
  expect(r.state).toBe("stopped");
  expect(r.states).toEqual(["playing", "stopped"]);
});

test("pause and resume pick up on the same sentence (#52)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  await page.evaluate(() => window.harness.reader!.readAloud(window.speech.engine));
  await spokenAtLeast(page, 4);
  const paused = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    reader.pauseReading();
    const last = window.speech.spoken.at(-1)!.text;
    const count = window.speech.spoken.length;
    await new Promise((res) => setTimeout(res, 100));
    return { last, count, after: window.speech.spoken.length, state: reader.readAloudState };
  });
  expect(paused.state).toBe("paused");
  expect(paused.after, "nothing spoken while paused").toBe(paused.count);
  await page.evaluate(() => window.harness.reader!.resumeReading());
  await spokenAtLeast(page, paused.count + 1);
  const resumed = await page.evaluate(() => {
    const reader = window.harness.reader!;
    const state = reader.readAloudState;
    reader.stopReading();
    return { state };
  });
  expect(resumed.state).toBe("playing");
  const again = await page.evaluate((n) => window.speech.spoken[n].text, paused.count);
  expect(again).toBe(paused.last);
});

test("reading carries on into the next chapter (#52)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const startSection = reader.contents()[0].sectionIndex;
    await reader.readAloud(window.speech.engine);
    // Skip paragraph by paragraph to the end of the chapter.
    for (let i = 0; i < 200 && reader.contents()[0].sectionIndex === startSection; i++) {
      const n = window.speech.spoken.length;
      reader.skipReading(1);
      for (let w = 0; w < 100 && window.speech.spoken.length === n; w++) await new Promise((res) => setTimeout(res, 5));
    }
    const state = reader.readAloudState;
    const last = window.speech.spoken.at(-1)!;
    reader.stopReading();
    return { startSection, section: reader.contents()[0].sectionIndex, state, last };
  });
  expect(r.section).toBeGreaterThan(r.startSection);
  expect(r.state).toBe("playing");
  expect(r.last.section, "speaking the new chapter").toBe(r.section);
});
