// Break reminders and session timer (#51): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { breakDue, sessionMinutes, touchSession } from "../../src/lib/comfort.ts";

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
