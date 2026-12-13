/* Sound check (Step 9B): is someone speaking? Plain arithmetic on loudness numbers, so it can be tested without a microphone.
   It measures only how loud the sound is and how much of its energy lies in the range of the human voice (300 to 3400 Hz).
   No words are understood and no voice is identified. It cannot tell two voices apart: that needs a heavy model on a server.

   IMPORTANT: the numbers in AUDIO_CONFIG are untuned starting values. Fans, keyboards, music and a TV in the room can
   fool it, and so can a quiet speaker. That is why an event is only a note for a person to look at. */

export const AUDIO_CONFIG = Object.freeze({
  frameMs: 100, // the sound is looked at every 100 ms
  minRms: 0.012, // quieter than this is never speech (scale 0 to 1, full volume = 1)
  floorMultiplier: 3, // speech must be this many times louder than the background noise
  floorStart: 0.004, // background level before anything is known
  speechBandMin: 0.5, // at least this share of the energy must lie between 300 and 3400 Hz
  modulationFrames: 6, // the loudness of this many recent frames is compared ...
  modulationMin: 0.15, // ... and must vary by at least this much (std / mean). Speech goes up and down between syllables; a fan or hum does not.
  enterFrames: 3, // 300 ms of voice in a row starts a burst of speech
  exitFrames: 5, // 500 ms of quiet ends it
  confirmMs: 3000, // multiple-choice round: this much speech within one episode is an event
  episodeGapMs: 2000, // quiet shorter than this does not split an episode
  burstMs: 2000, // voice interview: one unbroken burst this long is compared with the mouth
  cooldownMs: 15000, // after an event, the same kind of event is held back this long
});

export const SPEECH_BAND_HZ = [300, 3400];
const RUMBLE_HZ = 50; // below this (mains hum, handling noise) is left out of the total

/** Root-mean-square level of one block of samples (-1 to 1). 0 for an empty or silent block. */
export function rmsOf(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Share of the sound energy that lies in the voice band. db = one value in decibels per frequency bin (as AnalyserNode gives). */
export function bandRatio(db, sampleRate, fftSize) {
  if (!db || db.length === 0 || !(sampleRate > 0) || !(fftSize > 0)) return 0;
  const binHz = sampleRate / fftSize;
  let total = 0;
  let band = 0;
  for (let i = 0; i < db.length; i++) {
    const hz = i * binHz;
    if (hz < RUMBLE_HZ) continue;
    const p = Number.isFinite(db[i]) ? 10 ** (db[i] / 10) : 0; // -Infinity (digital silence) is 0 energy
    total += p;
    if (hz >= SPEECH_BAND_HZ[0] && hz <= SPEECH_BAND_HZ[1]) band += p;
  }
  return total > 0 ? band / total : 0;
}

export const frameFromAnalyser = (timeData, db, sampleRate, fftSize) => ({ rms: rmsOf(timeData), bandRatio: bandRatio(db, sampleRate, fftSize) });

const median = (list) => {
  const a = [...list].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class SpeechMonitor {
  constructor(cfg = AUDIO_CONFIG) {
    this.cfg = cfg;
    this.floor = cfg.floorStart;
    this.voicedRun = 0;
    this.quietRun = 0;
    this.active = false;
    this.burstStart = null;
    this.burstAnnounced = false;
    this.episode = null;
    this.lastAnnounced = { episode: null, burst: null };
    this.suppressedUntil = 0;
    this.recent = []; // loudness of the last few frames
    this.last = { rms: 0, bandRatio: 0, voiced: false }; // the latest look, for the diagnostics page
    this.stats = { frames: 0, nonZero: 0, suppressed: 0 };
    // Optional callbacks.
    this.onActive = null; // (true | false): speech started or stopped
    this.onEpisode = null; // ({ startedAt, at }): enough speech in one episode (multiple-choice round)
    this.onBurst = null; // ({ startedAt, at }): one unbroken burst long enough to check against the mouth (voice interview)
  }

  threshold() {
    return Math.max(this.cfg.minRms, this.floor * this.cfg.floorMultiplier);
  }

  /** Learn the background level from a few recent readings (for example when the candidate presses Start).
      Ignored when the readings vary like speech: someone talking at that moment must not set the "background". */
  calibrate(rmsList) {
    const quiet = rmsList.filter((r) => r > 0);
    if (quiet.length < 5) return false;
    const mean = quiet.reduce((a, b) => a + b, 0) / quiet.length;
    const sd = Math.sqrt(quiet.reduce((a, b) => a + (b - mean) ** 2, 0) / quiet.length);
    if (sd / mean >= this.cfg.modulationMin) return false;
    this.floor = clamp(median(quiet), 0.0005, 0.05);
    return true;
  }

  /** Ignore everything until time t. Used while the page itself speaks a question aloud (the microphone would hear it). */
  suppress(untilT) {
    this.suppressedUntil = untilT;
    this._stop();
  }

  /** How much the loudness of the recent frames varies (standard deviation / mean). null until enough frames have been seen. */
  _variation() {
    const n = this.cfg.modulationFrames;
    if (this.recent.length < n) return null;
    const last = this.recent.slice(-n);
    const mean = last.reduce((a, b) => a + b, 0) / n;
    if (mean <= 0) return 0;
    return Math.sqrt(last.reduce((a, b) => a + (b - mean) ** 2, 0) / n) / mean;
  }

  _stop() {
    this.voicedRun = 0;
    this.quietRun = 0;
    if (this.active) {
      this.active = false;
      this.onActive?.(false);
    }
    this.burstStart = null;
  }

  _cooled(kind, t) {
    const last = this.lastAnnounced[kind];
    return last === null || t - last >= this.cfg.cooldownMs;
  }

  ingest(frame, t) {
    const c = this.cfg;
    this.stats.frames += 1;
    if (frame.rms > 0) this.stats.nonZero += 1;
    if (t < this.suppressedUntil) {
      this.recent = [];
      this.stats.suppressed += 1;
      return { voiced: false, active: false, suppressed: true };
    }
    this.recent.push(frame.rms);
    if (this.recent.length > c.modulationFrames * 2) this.recent.shift();
    const variation = this._variation();
    const voiced = frame.rms >= this.threshold() && frame.bandRatio >= c.speechBandMin && variation !== null && variation >= c.modulationMin;
    // The background level is learned ONLY from steady frames. The quiet moments between syllables of speech vary
    // like speech, so they must not pull the background up (it would then drown out the speaker).
    if (variation !== null && variation < c.modulationMin && frame.rms > 0) this.floor = clamp(this.floor * 0.95 + frame.rms * 0.05, 0.0005, 0.05);
    if (voiced) {
      this.voicedRun += 1;
      this.quietRun = 0;
    } else {
      this.quietRun += 1;
      if (!this.active) this.voicedRun = 0;
    }

    if (!this.active && this.voicedRun >= c.enterFrames) {
      this.active = true;
      this.burstStart = t - (c.enterFrames - 1) * c.frameMs;
      this.burstAnnounced = false;
      if (!this.episode || t - this.episode.lastSpeechAt > c.episodeGapMs) {
        this.episode = { start: this.burstStart, speechMs: (c.enterFrames - 1) * c.frameMs, lastSpeechAt: t, announced: false };
      }
      this.onActive?.(true);
    }
    if (this.active) {
      // After rearm() a burst that is already running gets a fresh episode and a fresh start time, counted from now.
      if (this.burstStart === null) this.burstStart = t;
      if (voiced && !this.episode) this.episode = { start: t, speechMs: 0, lastSpeechAt: t, announced: false };
      if (voiced && this.episode) {
        this.episode.speechMs += c.frameMs;
        this.episode.lastSpeechAt = t;
      }
      if (this.episode && !this.episode.announced && this.episode.speechMs >= c.confirmMs) {
        this.episode.announced = true;
        if (this._cooled("episode", t)) {
          this.lastAnnounced.episode = t;
          this.onEpisode?.({ startedAt: this.episode.start, at: t });
        }
      }
      if (!this.burstAnnounced && t - this.burstStart >= c.burstMs) {
        this.burstAnnounced = true;
        if (this._cooled("burst", t)) {
          this.lastAnnounced.burst = t;
          this.onBurst?.({ startedAt: this.burstStart, at: t });
        }
      }
      if (this.quietRun >= c.exitFrames) this._stop();
    }
    this.last = { rms: frame.rms, bandRatio: frame.bandRatio, voiced };
    return { voiced, active: this.active, suppressed: false };
  }

  /** A round has just started: an episode of speech that began before it must not hide a new one. */
  rearm() {
    this.episode = null;
    this.lastAnnounced = { episode: null, burst: null };
    this.burstAnnounced = false;
    this.burstStart = null;
  }

  /** Numbers for the diagnostics page. */
  debug() {
    return { ...this.last, floor: this.floor, threshold: this.threshold(), variation: this._variation(), active: this.active, minVariation: this.cfg.modulationMin, minBand: this.cfg.speechBandMin };
  }

  /** How much was really listened to. "unavailable" when the microphone gave silence all the time (muted or broken).
      `since` = a copy of stats taken when the round began, so only that round is counted. */
  coverage(since = { frames: 0, nonZero: 0, suppressed: 0 }) {
    const frames = this.stats.frames - since.frames;
    const nonZero = this.stats.nonZero - since.nonZero;
    const suppressed = this.stats.suppressed - since.suppressed;
    const analysed = frames - suppressed;
    if (frames === 0 || nonZero / frames < 0.05) return { status: "unavailable", samples: 0 };
    if (suppressed / frames > 0.5) return { status: "partial", samples: analysed }; // mostly the page's own voice: little was listened to
    return { status: "on", samples: analysed };
  }
}
