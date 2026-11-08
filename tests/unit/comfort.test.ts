// Break reminders and session timer (#51): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { breakDue, parseSchedule, scheduledPeriod, sessionMinutes, touchSession } from "../../src/lib/comfort.ts";

const MIN = 60_000;

test("reminders come after the chosen reading time, and never when off", () => {
  let s = touchSession(null, 0);
  for (let t = MIN; t <= 19 * MIN; t += MIN) s = touchSession(s, t);
  assert.equal(breakDue(s, 20, 19 * MIN), false);
  s = touchSession(s, 20 * MIN);
  assert.equal(breakDue(s, 20, 20 * MIN), true);
  assert.equal(breakDue(s, 0, 20 * MIN), false, "off by default");
  assert.equal(sessionMinutes(s, 20 * MIN), 20);
});

test("a break of five minutes or more starts a new session", () => {
  let s = touchSession(null, 0);
  s = touchSession(s, 18 * MIN);
  s = touchSession(s, 30 * MIN); // away 12 minutes
  assert.equal(sessionMinutes(s, 30 * MIN), 0);
  assert.equal(breakDue(s, 20, 31 * MIN), false);
});

test("scheduled themes: system mode follows dark mode; set times wrap past midnight", () => {
  const s = { mode: "times" as const, day: "vellum", night: "archivist", dayFrom: "07:00", nightFrom: "20:00" };
  const at = (h: number, m = 0) => new Date(2026, 10, 8, h, m);
  assert.equal(scheduledPeriod(s, at(6, 59), false), "night");
  assert.equal(scheduledPeriod(s, at(7, 0), false), "day");
  assert.equal(scheduledPeriod(s, at(19, 59), false), "day");
  assert.equal(scheduledPeriod(s, at(20, 0), false), "night");
  const late = { ...s, dayFrom: "10:00", nightFrom: "02:00" };
  assert.equal(scheduledPeriod(late, at(1, 0), false), "day", "day spans midnight");
  assert.equal(scheduledPeriod(late, at(3, 0), false), "night");
  assert.equal(scheduledPeriod({ ...s, mode: "system" }, at(12), true), "night");
  assert.equal(scheduledPeriod({ ...s, mode: "off" }, at(12), true), null);
});

test("schedules are validated", () => {
  assert.deepEqual(parseSchedule({ mode: "times", dayFrom: "25:00", nightFrom: "nope" }), {
    mode: "times",
    day: "vellum",
    night: "archivist",
    dayFrom: "07:00",
    nightFrom: "20:00",
  });
  assert.equal(parseSchedule(null).mode, "off");
});
