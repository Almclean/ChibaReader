// Voice choice for read aloud (#52, #98), shared by the Web Speech and native engines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickVoice, voicesFor, type Voice } from "../../src/lib/speech.ts";

const v = (voiceURI: string, lang: string, isDefault = false): Voice => ({
  voiceURI,
  name: voiceURI,
  lang,
  default: isDefault,
});
const voices = [v("Zira", "en-US"), v("David", "en-US", true), v("Hortense", "fr-FR"), v("Hazel", "en_GB")];

test("voices for a book's language, the system default first", () => {
  assert.deepEqual(
    voicesFor(voices, "en").map((x) => x.voiceURI),
    ["David", "Hazel", "Zira"],
  );
  assert.deepEqual(
    voicesFor(voices, "fr-CA").map((x) => x.voiceURI),
    ["Hortense"],
  );
  assert.equal(voicesFor(voices, undefined).length, 4);
});

test("the chosen voice wins if installed, else the best for the language", () => {
  assert.equal(pickVoice(voices, "en", "Hazel")?.voiceURI, "Hazel");
  assert.equal(pickVoice(voices, "en", "Missing")?.voiceURI, "David");
  assert.equal(pickVoice(voices, "de", null), undefined);
});
