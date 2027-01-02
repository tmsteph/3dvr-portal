#!/usr/bin/env python3
"""Thomas Tiny: tiny character GRU model, pure numpy, CPU only.
Data: public-domain excerpts + original mission lines in data.txt. No private data.
Usage: python3 train.py [--steps 600] | python3 train.py --generate "seed" [--chars 300] [--temp 0.8]
"""
import argparse, json, time
import numpy as np

import os
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
H = 320  # hidden size, ~360k params at this vocab

def load_data():
    text = open(f'{HERE}/data.txt').read()
    chars = sorted(set(text))
    stoi = {c: i for i, c in enumerate(chars)}
    data = np.array([stoi[c] for c in text], dtype=np.int64)
    return text, chars, stoi, data

def init_params(V, rng):
    s = lambda *shape: (rng.standard_normal(shape) * 0.08).astype(np.float64)
    return {
        'Wz': s(V, H), 'Uz': s(H, H), 'bz': np.zeros(H),
        'Wr': s(V, H), 'Ur': s(H, H), 'br': np.zeros(H),
        'Wh': s(V, H), 'Uh': s(H, H), 'bh': np.zeros(H),
        'Wy': s(H, V), 'by': np.zeros(V),
    }

def sigmoid(x): return 1.0 / (1.0 + np.exp(-np.clip(x, -30, 30)))

def forward(params, xs, h):
    """xs: list of input indices. Returns cache, probs per step, final h."""
    cache, probs = [], []
    for x in xs:
        z = sigmoid(params['Wz'][x] + h @ params['Uz'] + params['bz'])
        r = sigmoid(params['Wr'][x] + h @ params['Ur'] + params['br'])
        n = np.tanh(params['Wh'][x] + (r * h) @ params['Uh'] + params['bh'])
        h_new = (1 - z) * n + z * h
        logits = h_new @ params['Wy'] + params['by']
        e = np.exp(logits - logits.max()); p = e / e.sum()
        cache.append((x, h, z, r, n, h_new)); probs.append(p); h = h_new
    return cache, probs, h

def backward(params, cache, probs, ys):
    grads = {k: np.zeros_like(v) for k, v in params.items()}
    dh = np.zeros(H); loss = 0.0
    for t in reversed(range(len(ys))):
        x, h_prev, z, r, n, h = cache[t]
        p = probs[t].copy(); loss -= np.log(p[ys[t]] + 1e-12)
        dlogits = p; dlogits[ys[t]] -= 1
        grads['Wy'] += np.outer(h, dlogits); grads['by'] += dlogits
        dh = dh + dlogits @ params['Wy'].T
        dn = dh * (1 - z); dz = dh * (h_prev - n); dh_prev = dh * z
        dn_raw = dn * (1 - n * n)
        grads['Wh'][x] += dn_raw; grads['bh'] += dn_raw
        grads['Uh'] += np.outer(r * h_prev, dn_raw)
        drh = dn_raw @ params['Uh'].T
        dr = drh * h_prev; dh_prev += drh * r
        dr_raw = dr * r * (1 - r)
        grads['Wr'][x] += dr_raw; grads['br'] += dr_raw
        grads['Ur'] += np.outer(h_prev, dr_raw); dh_prev += dr_raw @ params['Ur'].T
        dz_raw = dz * z * (1 - z)
        grads['Wz'][x] += dz_raw; grads['bz'] += dz_raw
        grads['Uz'] += np.outer(h_prev, dz_raw); dh_prev += dz_raw @ params['Uz'].T
        dh = dh_prev
    return grads, loss / len(ys)

def train(steps):
    text, chars, stoi, data = load_data()
    V = len(chars); rng = np.random.default_rng(7)
    params = init_params(V, rng)
    n_params = sum(v.size for v in params.values())
    m = {k: np.zeros_like(v) for k, v in params.items()}
    v = {k: np.zeros_like(v) for k, v in params.items()}
    seq = 64; lr = 0.003; t0 = time.time(); losses = []
    for step in range(1, steps + 1):
        i = rng.integers(0, len(data) - seq - 1)
        xs, ys = data[i:i+seq], data[i+1:i+seq+1]
        cache, probs, _ = forward(params, xs, np.zeros(H))
        grads, loss = backward(params, cache, probs, ys)
        losses.append(loss)
        for k in params:  # Adam + clip
            g = np.clip(grads[k], -5, 5)
            m[k] = 0.9 * m[k] + 0.1 * g; v[k] = 0.999 * v[k] + 0.001 * g * g
            mh = m[k] / (1 - 0.9 ** step); vh = v[k] / (1 - 0.999 ** step)
            params[k] -= lr * mh / (np.sqrt(vh) + 1e-8)
        if step % 100 == 0 or step == 1:
            print(f'step {step}/{steps} loss {np.mean(losses[-100:]):.3f} elapsed {time.time()-t0:.1f}s', flush=True)
    elapsed = time.time() - t0
    np.savez_compressed(f'{HERE}/model.npz', chars=np.array(chars), **{k: v.astype(np.float32) for k, v in params.items()})
    log = {'params': int(n_params), 'vocab': V, 'hidden': H, 'data_chars': len(text),
           'steps': steps, 'seq_len': seq, 'final_loss_avg100': float(np.mean(losses[-100:])),
           'first_loss_avg100': float(np.mean(losses[:100])), 'train_seconds': round(elapsed, 1)}
    open(f'{HERE}/training-log.json', 'w').write(json.dumps(log, indent=2))
    print(json.dumps(log, indent=2))

def generate(seed, chars_out, temp, rng_seed=42):
    d = np.load(f'{HERE}/model.npz', allow_pickle=False)
    chars = list(d['chars']); stoi = {c: i for i, c in enumerate(chars)}
    params = {k: d[k].astype(np.float64) for k in d.files if k != 'chars'}
    rng = np.random.default_rng(rng_seed)
    h = np.zeros(H); out = seed
    for c in seed[:-1]:
        if c in stoi:
            _, _, h = forward(params, [stoi[c]], h)
    x = stoi.get(seed[-1], stoi[' '])
    for _ in range(chars_out):
        _, probs, h = forward(params, [x], h)
        p = probs[0] ** (1.0 / temp); p /= p.sum()
        x = int(rng.choice(len(chars), p=p)); out += chars[x]
    return out

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--steps', type=int, default=600)
    ap.add_argument('--generate', type=str, default=None)
    ap.add_argument('--chars', type=int, default=300)
    ap.add_argument('--temp', type=float, default=0.8)
    ap.add_argument('--seed', type=int, default=42)
    a = ap.parse_args()
    if a.generate:
        print(generate(a.generate, a.chars, a.temp, a.seed))
    else:
        train(a.steps)
