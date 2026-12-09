"""Writes the fake microphone files used by Chromium (--use-file-for-fake-audio-capture). Standard library only.
speech.wav : 3 s of faint room noise, 20 s of speech-like sound (a 130 Hz voice with formants, 4 syllables a second), 3 s noise. It loops.
quiet.wav  : faint room noise only.
muted.wav  : exact zeros (a microphone that is muted).
This is a stand-in for a talking person: it tests the wiring and the thresholds on a clean signal, not real speech."""
import math, random, struct, sys, wave

SR = 48000
random.seed(7)

def write(path, seconds, fn):
    n = SR * seconds
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(b"".join(struct.pack("<h", max(-32767, min(32767, int(fn(i / SR) * 32767)))) for i in range(n)))

def noise(t): return random.uniform(-1, 1) * 0.003

def voice(t):
    f0 = 130 + 8 * math.sin(2 * math.pi * 0.7 * t)
    syll = (0.12 + 0.88 * math.sin(2 * math.pi * 4 * t) ** 2) * (0.45 + 0.55 * abs(math.sin(2 * math.pi * 0.9 * t)))  # 4 syllables a second, in phrases
    s = 0.0
    for k in range(1, 22):
        f = f0 * k
        if f > 3200: break
        env = math.exp(-((f - 600) / 500) ** 2) + 0.7 * math.exp(-((f - 1700) / 700) ** 2) + 0.05
        s += env * math.sin(2 * math.pi * f * t) / k ** 0.3
    return 0.3 * syll * s / 3 + noise(t)

def speech_wav(t):
    u = t % 26
    return noise(t) if (u < 3 or u >= 23) else voice(t)

out = sys.argv[1] if len(sys.argv) > 1 else "/tmp"
write(f"{out}/speech.wav", 26, speech_wav)
write(f"{out}/quiet.wav", 10, noise)
write(f"{out}/muted.wav", 10, lambda t: 0.0)
print("audio files written to", out)
