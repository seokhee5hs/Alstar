"""Run Magenta Basic RNN's frozen two-layer LSTM checkpoint on CPU."""
import json
import sys
from pathlib import Path

import numpy as np


def load_weights(directory):
    manifest = json.loads((directory / 'weights_manifest.json').read_text())[0]
    data = b''.join((directory / path).read_bytes() for path in manifest['paths'])
    weights = {}
    offset = 0
    for entry in manifest['weights']:
        size = int(np.prod(entry['shape']))
        weights[entry['name']] = np.frombuffer(data, '<f4', size, offset).reshape(entry['shape'])
        offset += size * 4
    return weights


def generate(weights, seed, steps, minor):
    rng = np.random.default_rng(seed)
    root = 60 + seed % 7
    third = 3 if minor else 4
    primer = [root, root, root + third, root + third, root + 7, root + 7, root + third, root + third]
    h = [np.zeros(512, dtype=np.float32) for _ in range(2)]
    c = [np.zeros(512, dtype=np.float32) for _ in range(2)]
    kernels, biases = [], []
    for layer in range(2):
        prefix = f'rnn/multi_rnn_cell/cell_{layer}/basic_lstm_cell/'
        kernels.append(weights[prefix + 'kernel'])
        biases.append(weights[prefix + 'bias'])
    readout = weights['fully_connected/weights']
    bias = weights['fully_connected/biases']
    melody = []
    event = root - 46
    pitch = root
    for index in range(steps):
        if index < len(primer):
            pitch = primer[index]
            event = pitch - 46 if index % 2 == 0 else 0
        elif event == 1:
            pitch = 0
        elif event >= 2:
            pitch = event + 46
        melody.append(pitch)
        x = np.zeros(38, dtype=np.float32)
        x[event] = 1
        for layer in range(2):
            gates = np.concatenate((x, h[layer])) @ kernels[layer] + biases[layer]
            i, j, f, o = np.split(np.clip(gates, -40, 40), 4)
            c[layer] = c[layer] / (1 + np.exp(-(f + 1))) + np.tanh(j) / (1 + np.exp(-i))
            h[layer] = np.tanh(c[layer]) / (1 + np.exp(-o))
            x = h[layer]
        logits = x @ readout + bias
        probabilities = np.exp((logits - logits.max()) / .92).astype(np.float64)
        event = int(rng.choice(38, p=probabilities / probabilities.sum()))
    return melody


if __name__ == '__main__':
    print(json.dumps(generate(load_weights(Path(sys.argv[1])), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == 'minor')))
