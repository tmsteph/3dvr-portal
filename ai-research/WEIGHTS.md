# Weights manifest

Browser `weights.json` files are committed. Large `.npz` checkpoints are gitignored (see `.gitignore`); retrain from the scripts + data in this tree, or use the archived copies on Thomas's ops workspace / Hetzner. Hashes below verify an archived copy matches the Dec 28, 2026 original.

| Checkpoint (gitignored) | Bytes | SHA-256 | Archived at |
|---|---:|---|---|
| `tiny-poet/model.npz` | 894200 | `d64f50c58056fdad147ba62c1c9780cc7c77c73ffaec05cbb0aab36ec44420a8` | `~/workspace/ops/` original Dec 28 folder |
| `thomas-tiny/model.npz` | 1291985 | `cd33279588f946c891abc903b0919d9cb9949af47c2d2b11c5a425b6bc1df427` | `~/workspace/ops/` original Dec 28 folder |
| `experiments/2026-12-28/story-tiny-v0.2-char.npz` | 1427718 | `9cd5110621efe8a9077313a0ef37c4b2e2cceb5beea58c7ac24e640d26ad5b24` | `~/workspace/ops/` original Dec 28 folder |
| `experiments/2026-12-28/word-tiny-v0.2-word.npz` | 4701391 | `f2ecb4bfb4f3520e9f407489a5624cce12e44f60eac567b6e26676c74eb81ac9` | `~/workspace/ops/` original Dec 28 folder |
| `experiments/paul-repro-2026-12-28/paul-repro-v0.1-char.npz` | 150772 | `61d2ec9db969bed08fa75eb41cf5ce863523d49aa7709eb3282073ffe45e591c` | `~/workspace/ops/` original Dec 28 folder |

Duplicate experiment checkpoints (`char-large-model.npz`, `word-model.npz`) were byte-identical aliases of Story/Word Tiny and were not duplicated here.
