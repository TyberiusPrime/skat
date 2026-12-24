"""Convert SkatZero's ONNX networks into the compact int8 files the web app loads.

usage: python tools/convert_models.py <skatzero checkout> [output dir]
needs: numpy, onnx

File layout (little endian), in this order:
  lstm W, lstm R, lstm bias, then weight + bias of the six dense layers.
  A weight matrix is stored as  float32 scale[n_out]  followed by  int8 [n_in][n_out],
  zero-padded to 4 bytes. Storing it by input column lets the app skip zero inputs.
The app derives all shapes from the network name, so there is no header.
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper


def quantize(weights):
    """weights: (n_out, n_in) -> (scale per output, int8 matrix)"""
    scale = np.abs(weights).max(axis=1) / 127
    scale[scale == 0] = 1
    return scale.astype("<f4"), np.round(weights / scale[:, None]).astype(np.int8)


def matrix_bytes(weights):
    scale, quantized = quantize(weights)
    raw = quantized.T.tobytes()
    return scale.tobytes() + raw + b"\0" * (-len(raw) % 4)


def load_weights(path):
    model = onnx.load(path)
    named = {i.name: numpy_helper.to_array(i) for i in model.graph.initializer}
    lstm = [i for i in model.graph.node if i.op_type == "LSTM"][0].input
    dense = [(named[f"fc_layers.{i}.weight"], named[f"fc_layers.{i}.bias"]) for i in range(0, 12, 2)]
    return named[lstm[1]][0], named[lstm[2]][0], named[lstm[3]][0], dense


def convert(path):
    w, r, bias, dense = load_weights(path)
    parts = [matrix_bytes(w), matrix_bytes(r), bias.astype("<f4").tobytes()]
    for weight, offset in dense:
        parts += [matrix_bytes(weight), offset.astype("<f4").tobytes()]
    return b"".join(parts)


def outcome_tables(root):
    """expected value at the first card -> probability of the six possible outcomes"""
    tables = {}
    for game in ["D", "DH", "G", "GH"]:
        values = np.load(root / f"bidding/data/values_{game}.npy")
        dists = np.load(root / f"bidding/data/outcome_distributions_{game}.npy").mean(axis=1)
        tables[game] = {
            "values": [round(float(v), 3) for v in values],
            "dists": [[round(float(p), 5) for p in row] for row in dists],
        }
    return tables


def main():
    root = Path(sys.argv[1])
    here = Path(__file__).resolve().parent.parent
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else here / "public/models"
    out.mkdir(parents=True, exist_ok=True)
    for path in sorted((root / "models/onnx").glob("*.onnx")):
        blob = convert(path)
        (out / f"{path.stem}.bin").write_bytes(blob)
        print(path.stem, len(blob))
    (here / "src/ai/outcomes.json").write_text(json.dumps(outcome_tables(root)) + "\n")


if __name__ == "__main__":
    main()
