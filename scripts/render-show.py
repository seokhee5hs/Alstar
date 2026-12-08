"""Render the original demo soundtrack with eSpeak NG, SciPy and FFmpeg."""
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
SHOW = json.loads((ROOT / "public/show.json").read_text())
RATE = 32000
rng = np.random.default_rng(21)
mix = np.zeros(round(SHOW["durationMs"] / 1000 * RATE))
voices = np.zeros_like(mix)
VOWELS = {
    "ah": (760, 1220, 2600),
    "oh": (490, 840, 2640),
    "oo": (320, 745, 2340),
    "eh": (550, 1820, 2500),
}


def timeline(duration):
    return np.arange(round(duration * RATE)) / RATE


def add(start, sound, volume, voice=False):
    index = round(start * RATE)
    count = min(len(sound), len(mix) - index)
    scaled = sound[:count] * volume
    mix[index:index + count] += scaled
    if voice:
        voices[index:index + count] += scaled


def envelope(t, attack, release):
    return np.clip(t / attack, 0, 1) * np.clip((t[-1] - t) / release, 0, 1)


def frequency(note):
    return 440 * 2 ** ((note - 69) / 12)


def sing(start, note, duration, vowel):
    t = timeline(duration)
    pitch = frequency(note)
    phase = 2 * np.pi * pitch * (t - .0015 * (1 - np.exp(-18 * t)))
    phase += .33 * np.sin(2 * np.pi * 5.2 * t) * np.clip((t - .15) * 4, 0, 1)
    partials = np.arange(1, min(30, int(6000 / pitch)) + 1)
    tone = np.zeros_like(t)
    for harmonic in partials:
        hz = pitch * harmonic
        resonance = sum(weight * np.exp(-.5 * ((hz - center) / width) ** 2)
                        for center, width, weight in zip(VOWELS[vowel], (135, 220, 370), (1.1, .8, .65)))
        tone += (.28 + resonance) / harmonic ** .9 * np.sin(harmonic * phase)
    breath = rng.normal(0, .035, len(t)) * np.exp(-18 * t)
    vocal = np.tanh(tone * 1.2 + breath) * envelope(t, .042, .085)
    add(start, vocal, .47, voice=True)
    add(start + .13, vocal, .085)


def arrangement(start, roots, line, bright):
    for beat in range(20):
        point = start + beat * .5
        root = roots[(beat // 4) % len(roots)]
        t = timeline(.26)
        kick = np.sin(2 * np.pi * (52 * t + 4.2 * (1 - np.exp(-24 * t)))) * np.exp(-17 * t)
        add(point, kick, .26 if beat % 2 == 0 else .18)
        if beat % 2:
            add(point, rng.normal(0, 1, len(t)) * np.exp(-27 * t), .072)
        for offset in (0, .25):
            hat = rng.normal(0, 1, len(t))
            add(point + offset, np.diff(hat, prepend=0) * np.exp(-63 * t), .022)
        t = timeline(.46)
        phase = 2 * np.pi * frequency(root) * t
        add(point, (.75 * np.sin(phase) + .23 * np.sin(2 * phase)) * envelope(t, .018, .105), .16)
        for step, offset in enumerate((0, .25)):
            t = timeline(.29)
            note = root + 24 + (0, 7, 12, 7)[(beat + step) % 4]
            phase = 2 * np.pi * frequency(note) * t
            tone = np.sin(phase) + (.31 if bright else .13) * np.sin(2 * phase)
            add(point + offset, tone * np.exp(-12 * t) * envelope(t, .008, .05), .055)
    for beat, note, length, vowel in line:
        sing(start + beat * .5, note, length * .5, vowel)


def announce(cue, next_cue, scratch):
    raw = scratch / "voice.wav"
    shaped = scratch / "shaped.wav"
    command = [os.environ.get("ALTER_STAGE_ESPEAK", "espeak-ng")]
    if data := os.environ.get("ALTER_STAGE_ESPEAK_DATA"):
        command.append(f"--path={data}")
    subprocess.run(command + ["-v", "ko", "-s", "175", "-p", "56", "-w", str(raw), cue["caption"]], check=True)
    sr, data = wavfile.read(raw)
    available = (next_cue - cue["at"]) / 1000 - .16
    tempo = max(1, len(data) / sr / available)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-af",
                    f"atempo={tempo:.4f},highpass=f=145,lowpass=f=5700", str(shaped)], check=True)
    sr, data = wavfile.read(shaped)
    divisor = math.gcd(sr, RATE)
    signal = resample_poly(data.astype(float) / 32768, RATE // divisor, sr // divisor)
    add(cue["at"] / 1000 + .035, np.tanh(signal * 1.35), .71, voice=True)


aurora = [(0, 72, 1.3, "ah"), (1.5, 76, 1.4, "eh"), (3, 79, 2.4, "oh"), (6, 76, 1.5, "ah"),
          (8, 74, 1.7, "eh"), (10, 76, 1.5, "oh"), (12, 81, 2.7, "ah"), (15, 79, 1.8, "oh"),
          (17, 76, 2.7, "oo")]
nova = [(0, 57, 1.6, "oh"), (2, 60, 1.2, "eh"), (3.5, 64, 2.2, "ah"), (6, 62, 1.8, "oh"),
        (8, 60, 1.5, "oo"), (10, 57, 1.6, "ah"), (12, 60, 1.3, "eh"), (14, 67, 2.8, "oh"),
        (17, 64, 2.8, "ah")]

with tempfile.TemporaryDirectory(prefix="alter-stage-audio-") as tmp:
    scratch = Path(tmp)
    for index, cue in enumerate(SHOW["cues"]):
        if cue["scene"] == "host":
            following = (SHOW["cues"][index + 1]["at"] if index + 1 < len(SHOW["cues"])
                         else SHOW["durationMs"])
            announce(cue, following, scratch)
    starts = {cue["scene"]: cue["at"] / 1000 for cue in SHOW["cues"] if cue["scene"] != "host"}
    arrangement(starts["aurora"], [48, 45, 41, 43, 48], aurora, True)
    arrangement(starts["nova"], [45, 41, 48, 43, 45], nova, False)
    pcm = np.int16(np.tanh(mix) * 32000)
    source = scratch / "show.wav"
    wavfile.write(source, RATE, pcm)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source),
                    "-codec:a", "libmp3lame", "-q:a", "3", str(ROOT / "public/show.mp3")], check=True)

    frame_samples = RATE // 25
    padded = np.pad(voices, (0, (-len(voices)) % frame_samples))
    rms = np.sqrt(np.mean(padded.reshape(-1, frame_samples) ** 2, axis=1))
    envelope_frames = np.round(100 * np.clip(rms / .21, 0, 1)).astype(int)
    (ROOT / "public/mouth.json").write_text(json.dumps(envelope_frames.tolist(), separators=(",", ":")))

if weights := os.environ.get("ALTER_STAGE_CREPE_WEIGHTS"):
    from judge_show import write_report

    write_report(ROOT, Path(weights), voices, RATE, starts, {"aurora": aurora, "nova": nova})
