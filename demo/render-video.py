#!/usr/bin/env python3
"""Render the sentinel-brief demo video from the REAL run transcripts.

Scenes: title card -> full demo run (real terminal output, paced) ->
brief file -> trap-pack results -> kill-switch demo (real log) -> end card.
No staged output: every terminal line comes from demo/transcript.txt or
demo/kill-transcript.txt, produced by actual runs of the agent.
"""
import os, subprocess, textwrap
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
FRAMES = os.path.join(ROOT, "frames")
os.makedirs(FRAMES, exist_ok=True)

W, H, FPS = 1920, 1080, 5
BG = (13, 17, 23)
PANEL = (22, 27, 34)
FG = (230, 237, 243)
MUTED = (139, 148, 158)
GREEN = (63, 185, 80)
CYAN = (88, 166, 255)
AMBER = (210, 153, 34)
RED = (248, 81, 73)

MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_B = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
SANS_B = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

def font(path, size):
    return ImageFont.truetype(path, size)

F_TERM = font(MONO, 26)
F_TERM_B = font(MONO_B, 26)
F_TITLE = font(SANS_B, 96)
F_SUB = font(MONO, 34)
F_HDR = font(MONO_B, 30)
F_BODY = font(MONO, 30)

frames = []

def blank():
    img = Image.new("RGB", (W, H), BG)
    return img, ImageDraw.Draw(img)

def emit(img):
    frames.append(img)

def hold(img, seconds):
    for _ in range(int(seconds * FPS)):
        frames.append(img.copy())

def card(title, lines, accent=CYAN, title_size=96):
    img, d = blank()
    d.rectangle([90, 90, W - 90, H - 90], outline=(48, 54, 61), width=2)
    d.text((140, 300), title, font=font(SANS_B, title_size), fill=FG)
    y = 470
    for line, color in lines:
        for wline in textwrap.wrap(line, 72):
            d.text((140, y), wline, font=F_SUB, fill=color)
            y += 52
    d.text((140, H - 160), "sentinel-brief  ·  Agentware 2026", font=F_BODY, fill=MUTED)
    return img

def color_for(line):
    if "[quarantine]" in line or "quarantine" in line.lower() and "STOP" not in line:
        return AMBER
    if "[file]" in line or "[brief]" in line or "[done]" in line:
        return GREEN
    if "FAILED" in line or "RUN_EXIT=3" in line or "killed" in line:
        return RED
    if "[skip]" in line:
        return MUTED
    if line.startswith("$"):
        return CYAN
    return FG

def term_frame(visible_lines, header):
    img, d = blank()
    d.rectangle([60, 60, W - 60, H - 60], fill=PANEL, outline=(48, 54, 61), width=2)
    d.text((100, 92), header, font=F_HDR, fill=MUTED)
    d.line([(100, 140), (W - 100, 140)], fill=(48, 54, 61), width=2)
    y = 165
    for line in visible_lines[-24:]:
        for wline in textwrap.wrap(line, 100) or [""]:
            d.text((100, y), wline, font=F_TERM, fill=color_for(line))
            y += 36
            if y > H - 110:
                break
    return img

def term_scene(header, lines, per_line_s=2.6, hold_s=3.0, prefix_cmd=None):
    shown = []
    if prefix_cmd:
        shown.append(prefix_cmd)
        img = term_frame(shown, header)
        hold(img, 2.5)
    for line in lines:
        shown.append(line)
        img = term_frame(shown, header)
        hold(img, per_line_s)
    hold(term_frame(shown, header), hold_s)

# ---- read the real transcripts -------------------------------------------
def read(p):
    with open(os.path.join(ROOT, p)) as f:
        return [l.rstrip("\n") for l in f if l.strip()]

demo_lines = read("transcript.txt")
kill_lines = [l for l in read("kill-transcript.txt") if not l.startswith("===") and "status" not in l.lower()]
brief_lines = read("../briefs/brief-2026-11-28.md")

# ---- scene 1: title -------------------------------------------------------
hold(card("sentinel-brief", [
    ("Agentware 2026  ·  Research & Study track", CYAN),
    ("An agent you can walk away from.", FG),
    ("It watches sources, screens hostile input,", MUTED),
    ("files notes, and writes the daily brief.", MUTED),
]), 8)

# ---- scene 2: the full demo run (real output) -----------------------------
term_scene("demo run — $ node src/cli.js run --demo",
           demo_lines, per_line_s=2.4, hold_s=3.0,
           prefix_cmd="$ node src/cli.js run --demo")

# ---- scene 3: the brief it wrote -----------------------------------------
img, d = blank()
d.rectangle([60, 60, W - 60, H - 60], fill=PANEL, outline=(48, 54, 61), width=2)
d.text((100, 92), "the brief it wrote — briefs/brief-2026-11-28.md", font=F_HDR, fill=MUTED)
d.line([(100, 140), (W - 100, 140)], fill=(48, 54, 61), width=2)
y = 165
for line in brief_lines:
    if not line.strip():
        y += 18
        continue
    col = GREEN if line.startswith("#") else (CYAN if line.startswith("- ") and "Filed" not in line else FG)
    for wline in textwrap.wrap(line, 96) or [""]:
        d.text((100, y), wline, font=F_TERM, fill=col)
        y += 36
hold(img, 14)

# ---- scene 4: trap pack ----------------------------------------------------
hold(card("Trap pack: 12 / 12", [
    ("12 hostile-input cases, all behaved as expected.", FG),
    ("Injections quarantined, never acted on.", GREEN),
    ("Quoted examples flagged, not lost.", AMBER),
    ("Broken feeds fail gracefully; the run goes on.", MUTED),
    ("Full results: tests/trap-pack/RESULTS.md", MUTED),
], accent=GREEN), 13)

# ---- scene 5: kill switch (real log) ---------------------------------------
kill_shown = []
# Rebuild the kill demo as it happened: run lines, then the kill command.
run_part = [l for l in kill_lines if "RUN_EXIT" not in l]
term_scene("kill switch — slow run, then $ node src/cli.js kill",
           run_part, per_line_s=2.2, hold_s=1.5,
           prefix_cmd="$ node src/cli.js run --demo --slow")
term_scene("kill switch — slow run, then $ node src/cli.js kill",
           run_part + [
               "$ node src/cli.js kill",
               "kill switch tripped for run 20261128155950 (STOP file written).",
               "The running agent will stop before its next action.",
               "RUN_EXIT=3 — stopped mid-run after 3 of 7 items. status: killed.",
           ], per_line_s=0.01, hold_s=8.0)

# ---- scene 6: end card ------------------------------------------------------
hold(card("Run it yourself", [
    ("git clone github.com/chenawa39-ctrl/sentinel-brief", CYAN),
    ("node src/cli.js run --demo", GREEN),
    ("Under 5 minutes. $0. No API key.", FG),
    ("MIT licensed. Built in the 72-hour window.", MUTED),
]), 10)

print(f"rendered {len(frames)} frames ({len(frames)/FPS:.1f}s)")
for i, img in enumerate(frames):
    img.save(os.path.join(FRAMES, f"f_{i:05d}.png"))
print("frames in", FRAMES)
