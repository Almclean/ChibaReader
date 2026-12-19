// Reading position saver (#158): node --test tests/unit/progress-saver.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createProgressSaver, type ProgressEntry } from "../../src/lib/progress-saver.ts";

const deferred = () => {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("holds relocates during book open until markReady(key) is called", async () => {
  const saved: ProgressEntry[] = [];
  const saver = createProgressSaver({
    persist: async (e) => {
      saved.push(e);
    },
    delayMs: 30,
  });

  saver.schedule("book-a", "cfi-1", 0.1);
  saver.schedule("book-a", "cfi-2", 0.2);
  assert.equal(saver.hasPendingOrInFlight(), false);
  await sleep(60);
  assert.deepEqual(saved, []);

  // Flushing before markReady must not write before the library row exists.
  await saver.flush();
  assert.deepEqual(saved, []);

  saver.markReady("book-a");
  assert.equal(saver.hasPendingOrInFlight(), true);
  assert.deepEqual(saved, []);

  await sleep(60);
  assert.deepEqual(saved, [{ key: "book-a", cfi: "cfi-2", fraction: 0.2 }]);
  assert.equal(saver.hasPendingOrInFlight(), false);
});

test("saves immediately (leading edge) on an isolated page turn once ready", async () => {
  const saved: ProgressEntry[] = [];
  const onSaved: ProgressEntry[] = [];
  let clock = 0;
  const saver = createProgressSaver({
    persist: async (e) => {
      saved.push(e);
    },
    onSave: (e) => onSaved.push(e),
    delayMs: 400,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.1);
  assert.deepEqual(saved, [{ key: "book-a", cfi: "cfi-1", fraction: 0.1 }]);
  await saver.flush();
  assert.deepEqual(onSaved, [{ key: "book-a", cfi: "cfi-1", fraction: 0.1 }]);

  // After delayMs elapses, another isolated page turn also writes on the leading edge.
  clock = 400;
  saver.schedule("book-a", "cfi-2", 0.2);
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "cfi-1", fraction: 0.1 },
    { key: "book-a", cfi: "cfi-2", fraction: 0.2 },
  ]);
  await saver.flush();
});

test("coalesces rapid burst of relocates into leading + single trailing save", async () => {
  const saved: ProgressEntry[] = [];
  let clock = 1000;
  const saver = createProgressSaver({
    persist: async (e) => {
      saved.push(e);
    },
    delayMs: 40,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.1);
  clock += 10;
  saver.schedule("book-a", "cfi-2", 0.2);
  clock += 10;
  saver.schedule("book-a", "cfi-3", 0.3);
  clock += 10;
  saver.schedule("book-a", "cfi-4", 0.4);

  // Only the leading write has fired inside the burst window.
  assert.deepEqual(saved, [{ key: "book-a", cfi: "cfi-1", fraction: 0.1 }]);
  assert.equal(saver.hasPendingOrInFlight(), true);

  await sleep(80);
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "cfi-1", fraction: 0.1 },
    { key: "book-a", cfi: "cfi-4", fraction: 0.4 },
  ]);
  assert.equal(saver.hasPendingOrInFlight(), false);
});

test("skips redundant duplicate (key, cfi, fraction) relocates", async () => {
  const saved: ProgressEntry[] = [];
  let clock = 0;
  const saver = createProgressSaver({
    persist: async (e) => {
      saved.push(e);
    },
    delayMs: 30,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.25);
  await saver.flush();

  clock = 500;
  saver.schedule("book-a", "cfi-1", 0.25);
  await saver.flush();
  assert.equal(saved.length, 1);

  // Changing fraction alone counts as a new location.
  saver.schedule("book-a", "cfi-1", 0.26);
  await saver.flush();
  assert.equal(saved.length, 2);

  // Returning to lastSaved while a different pending entry exists still updates pending.
  clock = 510;
  saver.schedule("book-a", "cfi-2", 0.5);
  saver.schedule("book-a", "cfi-1", 0.26);
  await saver.flush();
  assert.deepEqual(saved.at(-1), { key: "book-a", cfi: "cfi-1", fraction: 0.26 });
});

test("flush() immediately writes a pending trailing save and awaits completion", async () => {
  const gates = [deferred(), deferred()];
  let callIndex = 0;
  const saved: ProgressEntry[] = [];
  let clock = 0;
  const saver = createProgressSaver({
    persist: async (e) => {
      const gate = gates[callIndex++];
      await gate.promise;
      saved.push(e);
    },
    delayMs: 5000,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.1);
  gates[0].resolve();
  await saver.flush();

  clock = 100;
  saver.schedule("book-a", "cfi-2", 0.2);
  let flushed = false;
  const flushPromise = saver.flush().then(() => {
    flushed = true;
  });

  await sleep(10);
  assert.equal(flushed, false);
  assert.equal(callIndex, 2);

  gates[1].resolve();
  await flushPromise;
  assert.equal(flushed, true);
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "cfi-1", fraction: 0.1 },
    { key: "book-a", cfi: "cfi-2", fraction: 0.2 },
  ]);
});

test("flush() awaits an already in-flight save and serializes a newer pending write", async () => {
  const gates = [deferred(), deferred()];
  const events: string[] = [];
  let active = 0;
  let maxActive = 0;
  let callIndex = 0;
  let clock = 0;

  const saver = createProgressSaver({
    persist: async (e) => {
      const idx = callIndex++;
      active++;
      maxActive = Math.max(maxActive, active);
      events.push(`start:${e.cfi}`);
      await gates[idx].promise;
      events.push(`end:${e.cfi}`);
      active--;
    },
    delayMs: 5000,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.1);
  clock = 100;
  saver.schedule("book-a", "cfi-2", 0.2);

  let flushed = false;
  const flushPromise = saver.flush().then(() => {
    flushed = true;
  });
  // Calling clearReady() synchronously after flush() must not drop the queued write.
  saver.clearReady();

  await sleep(10);
  assert.equal(flushed, false);
  assert.deepEqual(events, ["start:cfi-1"]);

  gates[0].resolve();
  await sleep(10);
  assert.equal(flushed, false);
  assert.deepEqual(events, ["start:cfi-1", "end:cfi-1", "start:cfi-2"]);

  gates[1].resolve();
  await flushPromise;
  assert.equal(flushed, true);
  assert.equal(maxActive, 1);
  assert.deepEqual(events, ["start:cfi-1", "end:cfi-1", "start:cfi-2", "end:cfi-2"]);
});

test("switching books flushes book A cleanly without book B corrupting book A", async () => {
  const saved: ProgressEntry[] = [];
  let clock = 0;
  const saver = createProgressSaver({
    persist: async (e) => {
      saved.push(e);
    },
    delayMs: 400,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "a-1", 0.1);
  clock = 50;
  saver.schedule("book-a", "a-2", 0.2);

  await saver.flush();
  saver.clearReady();

  // Book B emits initial relocate before bookOpened finishes.
  saver.schedule("book-b", "b-1", 0.0);
  await saver.flush();
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "a-1", fraction: 0.1 },
    { key: "book-a", cfi: "a-2", fraction: 0.2 },
  ]);

  saver.markReady("book-b");
  await saver.flush();
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "a-1", fraction: 0.1 },
    { key: "book-a", cfi: "a-2", fraction: 0.2 },
    { key: "book-b", cfi: "b-1", fraction: 0.0 },
  ]);
});

test("persist failure does not reject flush() and allows retrying the same entry", async () => {
  let shouldFail = true;
  const saved: ProgressEntry[] = [];
  const onSaved: ProgressEntry[] = [];
  let clock = 0;

  const saver = createProgressSaver({
    persist: async (e) => {
      if (shouldFail) throw new Error("disk full");
      saved.push(e);
    },
    onSave: (e) => onSaved.push(e),
    delayMs: 400,
    now: () => clock,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.3);
  await assert.doesNotReject(() => saver.flush());
  assert.deepEqual(saved, []);
  assert.deepEqual(onSaved, []);
  assert.equal(saver.hasPendingOrInFlight(), false);

  shouldFail = false;
  clock = 500;
  saver.schedule("book-a", "cfi-1", 0.3);
  await saver.flush();
  assert.deepEqual(saved, [{ key: "book-a", cfi: "cfi-1", fraction: 0.3 }]);
  assert.deepEqual(onSaved, [{ key: "book-a", cfi: "cfi-1", fraction: 0.3 }]);
});

test("slow in-flight persist drains trailing write once timer has fired", async () => {
  const firstGate = deferred();
  const saved: ProgressEntry[] = [];
  let first = true;

  const saver = createProgressSaver({
    persist: async (e) => {
      if (first) {
        first = false;
        await firstGate.promise;
      }
      saved.push(e);
    },
    delayMs: 30,
  });

  saver.markReady("book-a");
  saver.schedule("book-a", "cfi-1", 0.1);
  saver.schedule("book-a", "cfi-2", 0.2);

  // Let the trailing timer fire while cfi-1 is still in flight.
  await sleep(60);
  assert.deepEqual(saved, []);

  firstGate.resolve();
  await sleep(20);
  assert.deepEqual(saved, [
    { key: "book-a", cfi: "cfi-1", fraction: 0.1 },
    { key: "book-a", cfi: "cfi-2", fraction: 0.2 },
  ]);
});
