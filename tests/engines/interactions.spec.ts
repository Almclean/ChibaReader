import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("a noteref opens its footnote instead of navigating (#40)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const before = reader.location!.cfi;
    const note = new Promise<{ text: string; type: string | null }>((resolve) =>
      reader.addEventListener(
        "footnote",
        (e) => {
          const { view, type } = (e as CustomEvent<{ view: HTMLElement; type: string | null }>).detail;
          // The note renders in its own small view (mounted in the reader's footnote host).
          const check = () => {
            const doc = (
              view as unknown as { renderer?: { getContents(): { doc: Document }[] } }
            ).renderer?.getContents()[0]?.doc;
            if (doc?.body?.textContent?.trim()) {
              resolve({ text: doc.body.textContent.trim(), type });
            } else setTimeout(check, 50);
          };
          check();
        },
        { once: true },
      ),
    );
    const { doc } = reader.contents()[0];
    (doc.querySelector('a[epub\\:type="noteref"], a[href^="#fn"]') as HTMLElement).click();
    const got = await note;
    return { ...got, moved: reader.location!.cfi !== before };
  });
  // Soft hyphens are expected where the engine uses the hyphenation fallback (#20).
  expect(r.text.replaceAll("­", "")).toContain("Footnote 1.");
  expect(r.type).toBe("footnote");
  expect(r.moved).toBe(false);
});

test("note references to a bare marker show the note it marks (#40)", async ({ page }) => {
  await open(page, "/books/fixtures/marker-notes.epub", { layout: { animated: false } });
  const notes = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const out: string[] = [];
    for (const id of ["r1", "r2", "r3", "r4"]) {
      const text = new Promise<string>((resolve) => {
        reader.addEventListener(
          "footnote",
          (e) => {
            const { view } = (e as CustomEvent<{ view: HTMLElement }>).detail;
            const r = view as unknown as { renderer?: { getContents(): { doc: Document }[] } };
            const check = (tries: number) => {
              const t = r.renderer?.getContents()[0]?.doc?.body?.textContent?.trim() ?? "";
              if (t || tries > 40) resolve(t);
              else setTimeout(() => check(tries + 1), 50);
            };
            check(0);
          },
          { once: true },
        );
      });
      (reader.contents()[0].doc.getElementById(id) as HTMLElement).click();
      out.push((await text).replaceAll("­", ""));
    }
    return out;
  });
  expect(notes[0]).toContain("Note one");
  expect(notes[1]).toContain("Note two");
  expect(notes[2]).toContain("Callout three");
  expect(notes[3]).toContain("Callout four");
});

test("in-book search streams matches with excerpts, ignoring case and diacritics (#41)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub");
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const run = async (q: string, opts = {}) => {
      const groups: { label: string; n: number; first: { pre: string; match: string; post: string } }[] = [];
      let progress = 0;
      for await (const u of reader.search(q, opts)) {
        if ("progress" in u) progress = u.progress;
        if ("group" in u) groups.push({ label: u.group.label, n: u.group.matches.length, first: u.group.matches[0] });
      }
      return { groups, progress };
    };
    return {
      plain: await run("chapter"),
      cased: await run("chapter", { matchCase: true }),
      accented: await run("chäpter"),
    };
  });
  expect(r.plain.groups.map((g) => g.label)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  expect(r.plain.groups[0].first.match.toLowerCase()).toBe("chapter");
  expect(r.plain.progress).toBe(1);
  expect(r.cased.groups.length).toBe(0);
  expect(r.accented.groups.length, "diacritics are ignored by default").toBe(3);
});

test("accent-insensitive matches map back to the original text exactly", async ({ page }) => {
  const r = await page.evaluate(() => {
    const strs = ["Café ", "naïve", " ÉCOLE 𝒜é end"];
    const run = (q: string, s: "base" | "case" = "base") => window.harness.searchStrings(strs, q, s);
    return {
      cafe: run("cafe"),
      naive: run("NAIVE"),
      ecole: run("ecole"),
      across: run("cafe nai"),
      astral: run("𝒜e"),
      cased: run("ECOLE", "case"),
    };
  });
  expect(r.cafe).toEqual(["Café"]);
  expect(r.naive).toEqual(["naïve"]);
  expect(r.ecole).toEqual(["ÉCOLE"]);
  expect(r.across).toEqual(["Café |naï"]);
  expect(r.astral).toEqual(["𝒜é"]);
  expect(r.cased, "case-sensitive, accents still ignored").toEqual(["ÉCOLE"]);
});

test("clicking a picture in the book offers it to the lightbox (#44)", async ({ page }) => {
  await open(page, "/books/fixtures/image-pages.epub", { layout: { animated: false, maxColumnCount: 1 } });
  const image = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const got = new Promise<{ src: string }>((resolve) =>
      reader.addEventListener("image", (e) => resolve((e as CustomEvent<{ src: string }>).detail), { once: true }),
    );
    const { doc } = reader.contents()[0];
    (doc.getElementById("plate_1") as unknown as SVGElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return got;
  });
  expect(image.src).toMatch(/^blob:/);
});

test("tapping an existing highlight in touch mode opens the annotation", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { touch: true, layout: { animated: false, maxColumnCount: 1 } });
  const result = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const { sectionIndex, doc } = reader.contents()[0];
    const p = [...doc.querySelectorAll("p")].find((el) => (el.textContent ?? "").length > 80)!;
    const text = p.firstChild!;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 40);
    const cfi = reader.view.getCFI(sectionIndex, range);
    reader.setHighlights([{ cfi, color: "rgba(255, 220, 100, 0.4)" }]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    let tapped = false;
    let annotationCfi: string | null = null;
    reader.addEventListener("tap", () => (tapped = true));
    reader.addEventListener("annotation", (e) => (annotationCfi = (e as CustomEvent<{ cfi: string }>).detail.cfi), {
      once: true,
    });

    const rect = range.getClientRects()[0];
    const touch = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    p.dispatchEvent(Object.assign(new Event("touchstart", { bubbles: true }), { touches: [touch] }));
    p.dispatchEvent(Object.assign(new Event("touchend", { bubbles: true }), { changedTouches: [touch] }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))));
    return { cfi, annotationCfi, tapped };
  });
  expect(result.annotationCfi).toBe(result.cfi);
  expect(result.tapped).toBe(false);
});

test("clicking an external link emits a cancelable external-link event", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const href = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const got = new Promise<string>((resolve) =>
      reader.addEventListener(
        "external-link",
        (e) => {
          e.preventDefault();
          resolve((e as CustomEvent<{ href: string }>).detail.href);
        },
        { once: true },
      ),
    );
    const { doc } = reader.contents()[0];
    const a = doc.createElement("a");
    a.href = "https://example.com";
    a.textContent = "External";
    doc.body.append(a);
    a.click();
    return got;
  });
  expect(href).toBe("https://example.com");
});
