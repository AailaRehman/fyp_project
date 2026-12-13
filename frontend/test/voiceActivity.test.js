import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIO_CONFIG, SpeechMonitor, bandRatio, frameFromAnalyser, rmsOf } from "../src/utils/voiceActivity.js";

const SR = 48000;
const FFT = 2048;
const BIN = SR / FFT; // 23.4 Hz per bin
const BINS = FFT / 2;

/** A spectrum in dB: quiet everywhere except the given { hz: dB } peaks. */
function spectrum(peaks, floorDb = -110) {
  const db = new Float32Array(BINS).fill(floorDb);
  for (const [hz, v] of Object.entries(peaks)) db[Math.round(Number(hz) / BIN)] = v;
  return db;
}
const VOICE = { 350: -30, 500: -25, 1000: -28, 2000: -35 }; // inside 300-3400 Hz
const sine = (amp, hz, n = 2048) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));

// Real speech goes up and down between syllables, so the pretend speech alternates between half and full level.
const speech = (rms = 0.1) => (i) => ({ rms: i % 2 ? rms : rms / 2, bandRatio: 0.9 });
const quiet = (rms = 0.002) => ({ rms, bandRatio: 0.5 });

/** Feeds `count` frames of the same kind, 100 ms apart, starting at t. Returns the next time. */
function feed(m, frame, count, t) {
  for (let i = 0; i < count; i++) m.ingest(typeof frame === "function" ? frame(i) : frame, t + i * 100);
  return t + count * 100;
}
/** A monitor that has already listened to one second of a quiet room (the detector needs a few frames to compare). */
const fresh = (cfg) => {
  const m = new SpeechMonitor(cfg);
  feed(m, quiet(), 10, 0);
  return m;
};
const watch = () => {
  const m = fresh();
  const log = { episodes: [], bursts: [], active: [] };
  m.onEpisode = (e) => log.episodes.push(e);
  m.onBurst = (e) => log.bursts.push(e);
  m.onActive = (a) => log.active.push(a);
  return { m, log };
};

test("loudness: silence is 0, a half-amplitude sine is about 0.354", () => {
  assert.equal(rmsOf(new Float32Array(100)), 0);
  assert.equal(rmsOf(new Float32Array(0)), 0);
  assert.equal(rmsOf(undefined), 0);
  assert.ok(Math.abs(rmsOf(sine(0.5, 440)) - 0.3535) < 0.005);
});

test("voice band share: a voice-like spectrum is high, mains hum and bass are low, digital silence is 0", () => {
  assert.ok(bandRatio(spectrum(VOICE), SR, FFT) > 0.95);
  assert.ok(bandRatio(spectrum({ 60: -20, 120: -25, 180: -30 }), SR, FFT) < 0.05); // hum
  assert.equal(bandRatio(spectrum({ 10: -5 }), SR, FFT), bandRatio(spectrum({}), SR, FFT)); // a loud rumble below 50 Hz changes nothing
  const mixed = bandRatio(spectrum({ 100: -20, 1000: -20 }), SR, FFT); // equal energy inside and outside the band
  assert.ok(mixed > 0.4 && mixed < 0.6, String(mixed));
  assert.equal(bandRatio(new Float32Array(BINS).fill(-Infinity), SR, FFT), 0);
  assert.equal(bandRatio(undefined, SR, FFT), 0);
  assert.equal(bandRatio(spectrum(VOICE), 0, FFT), 0);
  const f = frameFromAnalyser(sine(0.2, 500), spectrum(VOICE), SR, FFT);
  assert.ok(f.rms > 0.14 && f.bandRatio > 0.95);
});

test("a frame is speech only if it is loud enough AND mostly in the voice band", () => {
  const { m } = watch();
  const voiced = (frame) => { const x = fresh(); feed(x, frame, 4, 1000); return x.active; };
  assert.equal(voiced(speech(0.1)), true);
  assert.equal(voiced(speech(0.005)), false); // too quiet (below minRms)
  const loud = (bandRatio) => (i) => ({ rms: i % 2 ? 0.2 : 0.1, bandRatio });
  assert.equal(voiced(loud(0.2)), false); // loud but bass or a keyboard thump
  assert.equal(voiced(loud(0.49)), false); // just under the band limit
  assert.equal(voiced(loud(0.5)), true);
  assert.ok(m.threshold() >= AUDIO_CONFIG.minRms);
});

test("a noisy room raises the bar: the same level is speech in a quiet room, not in a noisy one", () => {
  const quietRoom = fresh();
  const noisyRoom = fresh();
  noisyRoom.calibrate(Array(30).fill(0.05)); // fan or street noise at 0.05
  feed(quietRoom, speech(0.1), 4, 1000);
  feed(noisyRoom, speech(0.1), 4, 1000);
  assert.equal(quietRoom.active, true);
  assert.equal(noisyRoom.active, false); // threshold is now 0.15
  feed(noisyRoom, speech(0.4), 4, 2000);
  assert.equal(noisyRoom.active, true); // clearly louder than the noise
});

test("calibration needs enough readings and ignores silence", () => {
  const m = new SpeechMonitor();
  const start = m.floor;
  m.calibrate([0.05, 0.05]); // too few
  assert.equal(m.floor, start);
  m.calibrate(Array(30).fill(0)); // all silence
  assert.equal(m.floor, start);
  m.calibrate(Array(30).fill(0.01));
  assert.equal(m.floor, 0.01);
  m.calibrate(Array(30).fill(5)); // absurd: kept in range
  assert.equal(m.floor, 0.05);
});

test("a steady noise, however loud, is not speech, and the background level adapts to it", () => {
  const m = fresh();
  const before = m.floor;
  const events = [];
  m.onEpisode = (e) => events.push(e);
  m.onBurst = (e) => events.push(e);
  feed(m, { rms: 0.05, bandRatio: 0.9 }, 60, 1000); // a fan switched on: loud, voice-like band, but it never varies
  assert.deepEqual(events, []); // the switch-on itself may look like a brief burst, but nothing lasts long enough to be an event
  assert.equal(m.active, false); // and once the noise is steady it is not speech
  assert.ok(m.floor > before * 5, String(m.floor));
  const learned = m.floor;
  feed(m, speech(0.6), 20, 8000); // real speech on top of it
  assert.equal(m.floor, learned); // speech does not raise the floor
  assert.equal(m.active, true);
});

test("the same level that varies like speech IS speech", () => {
  const m = fresh();
  feed(m, (i) => ({ rms: i % 3 === 0 ? 0.02 : 0.08, bandRatio: 0.9 }), 10, 1000);
  assert.equal(m.active, true);
});

test("a burst starts after 300 ms of voice and ends after 500 ms of quiet; short gaps do not break it", () => {
  const { m, log } = watch();
  let t = feed(m, speech(), 2, 1000);
  assert.equal(m.active, false); // 200 ms is not enough
  t = feed(m, quiet(), 1, t);
  t = feed(m, speech(), 3, t);
  assert.deepEqual(log.active, [true]);
  t = feed(m, quiet(), 4, t); // a 400 ms pause inside a sentence
  assert.equal(m.active, true);
  t = feed(m, speech(), 2, t);
  t = feed(m, quiet(), 5, t);
  assert.deepEqual(log.active, [true, false]);
});

test("multiple-choice round: 3 seconds of speech in one episode is one event; a cough is nothing", () => {
  const cough = watch();
  feed(cough.m, speech(), 3, 1000);
  feed(cough.m, quiet(), 20, 1300);
  assert.deepEqual(cough.log.episodes, []);

  const { m, log } = watch();
  let t = feed(m, speech(), 25, 1000); // 2.5 s: not yet
  assert.equal(log.episodes.length, 0);
  t = feed(m, speech(), 10, t); // past 3 s
  assert.equal(log.episodes.length, 1);
  assert.ok(log.episodes[0].at - log.episodes[0].startedAt >= 2900);
  feed(m, speech(), 40, t); // a long talk still gives one event
  assert.equal(log.episodes.length, 1);
});

test("an episode survives short quiet gaps and so adds up, but a long silence starts a new one", () => {
  const { m, log } = watch();
  let t = 1000;
  for (let i = 0; i < 4; i++) {
    t = feed(m, speech(), 9, t); // about 0.9 s of speech...
    t = feed(m, quiet(), 12, t); // ...then 1.2 s quiet (under the 2 s gap): same episode
  }
  assert.equal(log.episodes.length, 1); // 4 x 0.9 s reaches 3 s

  const slow = watch();
  t = 1000;
  for (let i = 0; i < 4; i++) {
    t = feed(slow.m, speech(), 9, t);
    t = feed(slow.m, quiet(), 30, t); // 3 s of silence between: a new episode each time
  }
  assert.equal(slow.log.episodes.length, 0);
});

test("after an event the same kind is held back for the cooldown", () => {
  const { m, log } = watch();
  let t = feed(m, speech(), 40, 1000); // first event
  t = feed(m, quiet(), 30, t);
  t = feed(m, speech(), 40, t); // second episode only ~7 s later: inside the 15 s cooldown
  assert.equal(log.episodes.length, 1);
  t = feed(m, quiet(), 200, t);
  feed(m, speech(), 40, t); // well after the cooldown
  assert.equal(log.episodes.length, 2);
});

test("voice interview: one unbroken burst of 2 seconds is reported once, with when it began", () => {
  const { m, log } = watch();
  let t = feed(m, speech(), 18, 1000); // 1.8 s
  assert.equal(log.bursts.length, 0);
  t = feed(m, speech(), 5, t);
  assert.equal(log.bursts.length, 1);
  assert.ok(log.bursts[0].startedAt >= 1000 && log.bursts[0].startedAt <= 1200);
  feed(m, speech(), 30, t);
  assert.equal(log.bursts.length, 1); // the same burst is not reported again
  const sentences = watch(); // many short sentences never reach 2 s in a row
  let u = 1000;
  for (let i = 0; i < 6; i++) { u = feed(sentences.m, speech(), 12, u); u = feed(sentences.m, quiet(), 6, u); }
  assert.equal(sentences.log.bursts.length, 0);
});

test("while the page speaks a question aloud, nothing is counted and any running burst is cut", () => {
  const { m, log } = watch();
  feed(m, speech(), 10, 1000);
  assert.equal(m.active, true);
  m.suppress(5000);
  assert.equal(m.active, false);
  assert.deepEqual(log.active, [true, false]);
  const next = feed(m, speech(), 40, 1000 + 1000); // the question being read: ignored (until 5000)
  assert.equal(log.episodes.length, 0);
  assert.equal(log.bursts.length, 0);
  assert.equal(m.stats.suppressed, 30); // the frames before 5000
  assert.equal(next, 6000);
  feed(m, speech(), 30, 6000); // after the tail, listening again
  assert.equal(log.bursts.length, 1);
});

test("coverage: a muted microphone is 'unavailable', mostly-suppressed is 'partial', normal is 'on'", () => {
  const muted = new SpeechMonitor();
  feed(muted, { rms: 0, bandRatio: 0 }, 100, 0);
  assert.deepEqual(muted.coverage(), { status: "unavailable", samples: 0 });
  assert.deepEqual(new SpeechMonitor().coverage(), { status: "unavailable", samples: 0 }); // never ran
  const normal = new SpeechMonitor();
  feed(normal, quiet(), 100, 0);
  assert.deepEqual(normal.coverage(), { status: "on", samples: 100 });
  const busy = new SpeechMonitor();
  busy.suppress(8000);
  feed(busy, quiet(), 100, 0); // 8 s of the page's own voice, then 2 s listened to
  assert.deepEqual(busy.coverage(), { status: "partial", samples: 20 });
});

test("a long stretch of speech does not make the detector deaf to it", () => {
  const { m, log } = watch();
  const before = m.floor;
  feed(m, speech(0.1), 600, 1000); // one minute of talking
  assert.ok(m.floor < before * 3, `floor drifted to ${m.floor}`);
  assert.equal(m.active, true);
  assert.equal(log.bursts.length, 1);
  assert.equal(log.episodes.length, 1);
  // and after a pause it hears the next sentence
  feed(m, quiet(), 30, 62000);
  feed(m, speech(0.1), 30, 70000);
  assert.equal(m.active, true);
});

test("calibration is refused while the readings vary like speech", () => {
  const m = new SpeechMonitor();
  const start = m.floor;
  assert.equal(m.calibrate([0.05, 0.1, 0.05, 0.1, 0.05, 0.1, 0.05, 0.1]), false); // someone is talking right now
  assert.equal(m.floor, start);
  assert.equal(m.calibrate(Array(10).fill(0.01)), true);
  assert.equal(m.floor, 0.01);
});

test("coverage of one round only counts that round", () => {
  const m = fresh(); // 10 frames before the round
  const since = { ...m.stats };
  feed(m, quiet(), 40, 1000);
  assert.deepEqual(m.coverage(since), { status: "on", samples: 40 });
  assert.deepEqual(m.coverage(), { status: "on", samples: 50 });
  const muted = fresh();
  const base = { ...muted.stats };
  feed(muted, { rms: 0, bandRatio: 0 }, 50, 1000); // the microphone went silent during the round
  assert.deepEqual(muted.coverage(base), { status: "unavailable", samples: 0 });
});

test("speech that began before the round must not hide speech during it", () => {
  const { m, log } = watch();
  feed(m, speech(), 40, 1000); // talking on the ready screen: an episode is announced
  assert.equal(log.episodes.length, 1);
  m.rearm();
  feed(m, speech(), 40, 5000); // still talking after Start: counted again
  assert.equal(log.episodes.length, 2);
});
