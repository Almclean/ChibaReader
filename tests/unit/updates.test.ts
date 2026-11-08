// Auto-update scheduling (#61): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_EVERY, checkDue, parseUpdatePrefs } from "../../src/lib/updates.ts";

test("update checks are on by default and survive damaged prefs", () => {
  assert.deepEqual(parseUpdatePrefs(null), { auto: true, lastCheck: 0 });
  assert.deepEqual(parseUpdatePrefs("not json"), { auto: true, lastCheck: 0 });
  assert.deepEqual(parseUpdatePrefs('{"auto":false,"lastCheck":"x"}'), { auto: false, lastCheck: 0 });
  assert.deepEqual(parseUpdatePrefs('{"lastCheck":123}'), { auto: true, lastCheck: 123 });
});

test("a check runs at most once a day, and never when turned off", () => {
  const now = 10 * CHECK_EVERY;
  assert.equal(checkDue({ auto: true, lastCheck: 0 }, now), true);
  assert.equal(checkDue({ auto: true, lastCheck: now - CHECK_EVERY / 2 }, now), false);
  assert.equal(checkDue({ auto: true, lastCheck: now - CHECK_EVERY }, now), true);
  assert.equal(checkDue({ auto: false, lastCheck: 0 }, now), false);
  // A clock that went backwards doesn't block checks forever.
  assert.equal(checkDue({ auto: true, lastCheck: now + CHECK_EVERY }, now), true);
});
