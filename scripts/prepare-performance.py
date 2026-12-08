"""Validate creator media and score a short recording with the CREPE Tiny model."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from PIL import Image, ImageOps

from judge_show import CrepeTiny, HOP, SAMPLE_RATE, WEIGHTS_SHA256, digest


def audio_format(path):
    with path.open("rb") as source:
        header = source.read(16)
    if header.startswith(b"RIFF") and header[8:12] == b"WAVE":
        return "wav"
    if header.startswith(b"ID3") or (header[:1] == b"\xff" and len(header) > 1 and header[1] & 224 == 224):
        return "mp3"
    if header.startswith(b"fLaC"):
        return "flac"
    if header.startswith(b"OggS"):
        return "ogg"
    if header[4:8] == b"ftyp":
        return "mov"
    if header.startswith(bytes.fromhex("1a45dfa3")):
        return "matroska"
    raise ValueError("STUDIO_AUDIO_FORMAT")


def prepare_image(source, destination):
    Image.MAX_IMAGE_PIXELS = 12_000_000
    try:
        with Image.open(source, formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS or getattr(image, "n_frames", 1) != 1:
                raise ValueError("STUDIO_IMAGE_FORMAT")
            if min(image.size) < 96:
                raise ValueError("STUDIO_IMAGE_DIMENSIONS")
            photo = ImageOps.exif_transpose(image)
            photo.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
            if photo.mode == "RGBA":
                background = Image.new("RGB", photo.size, "#171222")
                background.paste(photo, mask=photo.getchannel("A"))
                photo = background
            photo.convert("RGB").save(destination, format="JPEG", quality=88)
    except (OSError, Image.DecompressionBombError) as error:
        raise ValueError("STUDIO_IMAGE_FORMAT") from error


def run_ffmpeg(args):
    return subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", *args],
        capture_output=True, check=True, timeout=12,
    ).stdout


def prepare_audio(source, destination):
    format_name = audio_format(source)
    input_args = ["-f", format_name, "-i", str(source), "-map", "0:a:0", "-t", "61"]
    try:
        content = run_ffmpeg([*input_args, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "pipe:1"])
        raw = np.frombuffer(content, dtype="<f4")
        if not np.isfinite(raw).all():
            raise ValueError("STUDIO_AUDIO_FORMAT")
        duration = round(1000 * len(raw) / SAMPLE_RATE)
        if not 5000 <= duration <= 60_000:
            raise ValueError("STUDIO_AUDIO_DURATION")
        run_ffmpeg([*input_args, "-vn", "-ac", "2", "-ar", "44100", "-codec:a", "libmp3lame",
                    "-b:a", "128k", "-f", "mp3", str(destination)])
        return raw, duration
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise ValueError("STUDIO_AUDIO_FORMAT") from error


def points(ratio):
    return int(math.floor(np.clip(ratio, 0, 1) * 10_000 + .5))


def estimate_tempo(raw):
    frame_rate = 100
    frame_size = SAMPLE_RATE // frame_rate
    frames = raw[:len(raw) // frame_size * frame_size].reshape(-1, frame_size)
    envelope = np.log1p(50 * np.sqrt(np.mean(frames * frames, axis=1)))
    onset = np.maximum(np.diff(envelope), 0)
    if np.count_nonzero(onset > .08) < 4:
        return None
    onset -= onset.mean()
    lags = range(40, 84)
    correlations = []
    for lag in lags:
        first, second = onset[:-lag], onset[lag:]
        norm = np.linalg.norm(first) * np.linalg.norm(second)
        correlations.append(float(first @ second / norm) if norm else 0)
    best = int(np.argmax(correlations))
    if correlations[best] < .4:
        return None
    return round(60 * frame_rate / lags[best])


def estimate_chorus(raw, duration_ms):
    frame_size = SAMPLE_RATE // 10
    frames = raw[:len(raw) // frame_size * frame_size].reshape(-1, frame_size)
    energy = np.mean(frames * frames, axis=1)
    window = 10
    sustained = np.convolve(energy, np.ones(window) / window, mode="valid")
    start = max(window, round(duration_ms * .36 / 100))
    end = min(len(sustained), round(duration_ms * .65 / 100) + 1)
    if end <= start:
        return None
    lift = sustained[start:end] - sustained[start - window:end - window]
    best = int(np.argmax(lift))
    if lift[best] < max(float(sustained.max()) * .15, 1e-5):
        return None
    return (start + best) * 100


def analyze(model, raw):
    frames = sliding_window_view(np.pad(raw, (512, 512)), 1024)[::HOP][:-1]
    centered = frames - frames.mean(axis=1, keepdims=True)
    energy = centered.std(axis=1)
    active = energy >= max(.005, float(energy.max()) * .08)
    if active.sum() < 18:
        raise ValueError("STUDIO_AUDIO_SILENT")
    vocals = centered[active] / np.maximum(energy[active, np.newaxis], 1e-6)
    outputs = [model.predict(vocals[i:i + 32]) for i in range(0, len(vocals), 32)]
    pitch, confidence = (np.concatenate(values) for values in zip(*outputs))
    reliable = confidence >= .55
    if reliable.sum() < 12:
        raise ValueError("STUDIO_AUDIO_NO_MELODY")
    consecutive = np.diff(np.flatnonzero(active)) == 1
    adjacent = reliable[1:] & reliable[:-1] & consecutive
    changes = abs(np.diff(pitch))
    steady = changes[adjacent & (changes <= 90)]
    if len(steady) < 5:
        raise ValueError("STUDIO_AUDIO_NO_MELODY")
    coverage = float(reliable.mean())
    variation = float(np.mean(steady))
    saturation = float(np.mean(abs(raw) >= .995))
    return [
        {"id": "melodicClarity", "weightBps": 4000, "scoreBps": points(coverage),
         "reason": f"소리가 있는 분석 구간 {active.sum()}개 중 {coverage:.1%}에서 모델이 우세 피치를 감지했습니다."},
        {"id": "pitchSteadiness", "weightBps": 3500, "scoreBps": points(1 - variation / 65),
         "reason": f"인접한 지속음 구간 {len(steady)}개에서 우세 피치가 평균 {variation:.1f}센트 변했습니다. 음 전환은 제외했습니다."},
        {"id": "signalHeadroom", "weightBps": 2500, "scoreBps": points(1 - saturation / .03),
         "reason": f"전체 샘플의 {saturation:.3%}가 디지털 최대 레벨 99.5% 이상이었습니다."},
    ]


def main(directory):
    weights = Path(os.environ["ALTER_STAGE_CREPE_WEIGHTS"])
    model = CrepeTiny(weights)
    prepare_image(directory / "image", directory / "avatar.jpg")
    raw, duration_ms = prepare_audio(directory / "audio", directory / "recording.mp3")
    criteria = analyze(model, raw)
    print(json.dumps({
        "durationMs": duration_ms,
        "estimatedBpm": estimate_tempo(raw),
        "chorusAtMs": estimate_chorus(raw, duration_ms),
        "modelSha256": WEIGHTS_SHA256,
        "audioSha256": digest(directory / "recording.mp3"),
        "criteria": criteria,
        "scoreBps": (sum(item["scoreBps"] * item["weightBps"] for item in criteria) + 5000) // 10000,
    }))


if __name__ == "__main__":
    try:
        if sys.argv[1] == "--stage-image":
            prepare_image(Path(sys.argv[2]), Path(sys.argv[3]))
            print('{"ok": true}')
        else:
            main(Path(sys.argv[1]))
    except ValueError as error:
        if str(error).startswith("STUDIO_"):
            print(json.dumps({"error": str(error)}))
        else:
            raise
