// Voice choice for read aloud (#52, #98), shared by the Web Speech and native engines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NativeSpeechEngine, pickVoice, voicesFor, type Voice } from "../../src/lib/speech.ts";

const v = (voiceURI: string, lang: string, isDefault = false, quality?: number): Voice => ({
  voiceURI,
  name: voiceURI,
  lang,
  default: isDefault,
  quality,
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

test("higher-quality voices rank above default and standard voices", () => {
  const ranked = [
    v("Samantha", "en-US", true, 0),
    v("Daniel (Enhanced)", "en-GB", false, 1),
    v("Ava (Premium)", "en-US", false, 2),
  ];
  assert.deepEqual(
    voicesFor(ranked, "en").map((x) => x.voiceURI),
    ["Ava (Premium)", "Daniel (Enhanced)", "Samantha"],
  );
  assert.equal(pickVoice(ranked, "en", null)?.voiceURI, "Ava (Premium)");
});

test("the chosen voice wins if installed, else the best for the language", () => {
  assert.equal(pickVoice(voices, "en", "Hazel")?.voiceURI, "Hazel");
  assert.equal(pickVoice(voices, "en", "Missing")?.voiceURI, "David");
  assert.equal(pickVoice(voices, "de", null), undefined);
});

test("NativeSpeechEngine exposes queue controls only in queue mode", () => {
  const linux = new NativeSpeechEngine({ rate: 1, voice: null }, voices);
  assert.equal(linux.speakQueue, undefined);
  assert.equal(linux.pause, undefined);

  const ios = new NativeSpeechEngine({ rate: 1, voice: null }, voices, true);
  assert.equal(typeof ios.speakQueue, "function");
  assert.equal(typeof ios.pause, "function");
  assert.equal(typeof ios.resume, "function");
  assert.equal(typeof ios.seek, "function");
  assert.equal(typeof ios.sync, "function");
});
