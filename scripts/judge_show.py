"""Evaluate the fixed demo vocal stems using the pretrained CREPE tiny model."""
import hashlib
import json

import h5py
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from scipy.signal import resample_poly
from scipy.special import expit

# Official CREPE tiny weights, from https://github.com/marl/crepe/tree/models.
WEIGHTS_SHA256 = "409254d6a537cc432061112b7ec5f6fd283658f108fc2abc24db9c25858b42df"
CENT_GRID = np.arange(360) * 20 + 1997.3794084376191
SAMPLE_RATE = 16000
HOP = 640


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class CrepeTiny:
    """A NumPy inference port of the CREPE Keras architecture."""

    def __init__(self, weights):
        if digest(weights) != WEIGHTS_SHA256:
            raise ValueError("CREPE tiny weight hash does not match")
        with h5py.File(weights) as file:
            def parameters(layer):
                group = next(iter(file[layer].values()))
                return {key.split(":")[0]: np.asarray(value) for key, value in group.items()}
            self.layers = [(parameters(f"conv{i}"), parameters(f"conv{i}-BN")) for i in range(1, 7)]
            self.classifier = parameters("classifier")

    def predict(self, frames):
        signal = frames[..., np.newaxis].astype(np.float32)
        for index, (conv, bn) in enumerate(self.layers):
            kernel = conv["kernel"][:, 0, :, :]
            width, channels, filters = kernel.shape
            stride = 4 if index == 0 else 1
            length = signal.shape[1]
            output = (length + stride - 1) // stride
            padding = max(0, (output - 1) * stride + width - length)
            padded = np.pad(signal, ((0, 0), (padding // 2, padding - padding // 2), (0, 0)))
            windows = sliding_window_view(padded, width, axis=1)[:, ::stride].transpose(0, 1, 3, 2)
            values = windows.reshape(-1, width * channels) @ kernel.reshape(-1, filters) + conv["bias"]
            values = np.maximum(values, 0).reshape(len(frames), output, filters)
            values = (values - bn["moving_mean"]) * (bn["gamma"] / np.sqrt(bn["moving_variance"] + .001)) + bn["beta"]
            even = (output // 2) * 2
            signal = values[:, :even].reshape(len(frames), -1, 2, filters).max(axis=2)

        salience = expit(signal.reshape(len(frames), -1) @ self.classifier["kernel"] + self.classifier["bias"])
        best = salience.argmax(axis=1)
        neighborhood = abs(np.arange(360) - best[:, np.newaxis]) <= 4
        local = salience * neighborhood
        return (local @ CENT_GRID) / local.sum(axis=1), salience.max(axis=1)


def cents_for_note(midi):
    return 1200 * np.log2((440 * 2 ** ((midi - 69) / 12)) / 10)


def score_from_error(error, limit):
    return int(np.floor(np.clip(1 - error / limit, 0, 1) * 10000 + .5))


def describe(model, vocal, notes):
    frames = sliding_window_view(np.pad(vocal, (512, 512)), 1024)[::HOP][:-1]
    centered = frames - frames.mean(axis=1, keepdims=True)
    standardized = centered / np.maximum(centered.std(axis=1, keepdims=True), 1e-6)
    predictions = [model.predict(batch) for batch in np.array_split(standardized, 16)]
    pitch, confidence = (np.concatenate(values) for values in zip(*predictions))
    times = np.arange(len(frames)) * HOP / SAMPLE_RATE
    reliable = confidence >= .55
    errors, steady_deviations, onset_deltas = [], [], []
    expected_frames = 0

    bin_samples = SAMPLE_RATE // 100
    bins = vocal[:len(vocal) // bin_samples * bin_samples].reshape(-1, bin_samples)
    power = np.sqrt(np.mean(bins ** 2, axis=1))
    for beat, note, length, _vowel in notes:
        start = beat / 2
        duration = length / 2
        interior = (times >= start + .08) & (times < start + duration - .07)
        expected_frames += int(interior.sum())
        selected = pitch[interior & reliable]
        errors.extend(np.abs(selected - cents_for_note(note)))
        if len(selected) >= 3:
            steady_deviations.extend(np.abs(selected - np.median(selected)))
        onset_bin = round(start * 100)
        neighborhood = power[max(0, onset_bin - 5):onset_bin + 14]
        threshold = max(.015, .24 * neighborhood.max())
        hits = np.flatnonzero(neighborhood >= threshold)
        delta = abs(max(0, onset_bin - 5) + int(hits[0]) - onset_bin) * 10 if len(hits) else 150
        onset_deltas.append(delta)

    if not expected_frames or len(errors) / expected_frames < .65 or not steady_deviations:
        raise ValueError("Insufficient reliable vocal frames for a scored performance")
    coverage = len(errors) / expected_frames
    pitch_error = float(np.mean(errors))
    timing_error = float(np.mean(onset_deltas))
    vibrato = float(np.mean(steady_deviations))
    return [
        {"id": "pitch", "weightBps": 4500, "scoreBps": score_from_error(pitch_error, 150),
         "reason": f"기준 멜로디와 평균 {pitch_error:.1f}센트 차이였습니다. 분석 기준을 충족한 보컬 구간은 {coverage:.0%}입니다."},
        {"id": "timing", "weightBps": 3000, "scoreBps": score_from_error(timing_error, 150),
         "reason": f"보컬 시작점 {len(onset_deltas)}개를 기준 박자와 비교했습니다. 시작점은 평균 {timing_error:.1f}ms 차이였습니다."},
        {"id": "stability", "weightBps": 2500, "scoreBps": score_from_error(vibrato, 110),
         "reason": f"음을 유지하는 구간에서 각 음의 중심 높이보다 평균 {vibrato:.1f}센트 흔들렸습니다."},
    ]


def write_report(root, weights, vocal, sample_rate, starts, notes):
    model = CrepeTiny(weights)
    assessments = []
    for artist, line in notes.items():
        offset = round(starts[artist] * sample_rate)
        stem = vocal[offset:offset + sample_rate * 10]
        if sample_rate != SAMPLE_RATE:
            stem = resample_poly(stem, SAMPLE_RATE, sample_rate)
        assessments.append({
            "performanceVersion": f"demo-{artist}-performance-v3",
            "criteria": describe(model, stem, line),
        })

    audio_digest = digest(root / "public/show.mp3")
    rubric = "vocal-audio-rubric-v1"
    report_material = json.dumps([rubric, audio_digest, WEIGHTS_SHA256, assessments], sort_keys=True)
    report_id = hashlib.sha256(report_material.encode()).hexdigest()[:16]
    report = {
        "source": "ai",
        "rubricVersion": rubric,
        "inputVersion": f"crepe-tiny-{report_id}",
        "model": "CREPE Tiny",
        "modelSha256": WEIGHTS_SHA256,
        "audioSha256": audio_digest,
        "assessments": assessments,
        "scoresBps": [(sum(item["scoreBps"] * item["weightBps"] for item in entry["criteria"]) + 5000)
                      // 10000 for entry in assessments],
    }
    (root / "examples/ai-evaluation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
