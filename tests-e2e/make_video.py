"""Writes fake camera files for Chromium (--use-file-for-fake-video-capture). Standard library only.
dark.y4m : uniform dark picture (a covered lens).
still.y4m: a picture with detail that never changes (a frozen camera or a still image)."""
import sys
W, H, FRAMES = 320, 240, 20

def write(path, y_fn):
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{W} H{H} F10:1 Ip A1:1 C420jpeg\n".encode())
        for _ in range(FRAMES):
            f.write(b"FRAME\n")
            f.write(bytes(y_fn(x, y) for y in range(H) for x in range(W)))
            f.write(bytes([128]) * (W // 2 * H // 2) * 2)   # U and V planes: no colour

out = sys.argv[1] if len(sys.argv) > 1 else "/tmp"
write(f"{out}/dark.y4m", lambda x, y: 18)
write(f"{out}/still.y4m", lambda x, y: 40 + (x * 3 + y * 2) % 180 if ((x // 20) + (y // 20)) % 2 else 200 - (x + y) % 120)
print("video files written to", out)
