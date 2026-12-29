#!/usr/bin/env python3
"""Export model.npz to int8-quantized weights.json for browser inference."""
import base64, json
import numpy as np
import os
d = np.load(os.path.join(os.path.dirname(os.path.abspath(__file__)), "model.npz"), allow_pickle=False)
out = {"chars": list(d["chars"]), "H": 320, "weights": {}}
for k in d.files:
    if k == "chars": continue
    a = d[k].astype(np.float64).ravel()
    scale = float(np.abs(a).max() / 127) or 1.0
    q = np.clip(np.round(a / scale), -127, 127).astype(np.int8)
    out["weights"][k] = {"scale": scale, "b64": base64.b64encode(q.tobytes()).decode()}
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "site", "weights.json"), "w").write(json.dumps(out))
print("weights.json bytes", len(json.dumps(out)))
