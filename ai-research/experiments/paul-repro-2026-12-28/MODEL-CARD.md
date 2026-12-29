# paul-repro-v0.1-char
Dec 28, 2026. Independent reproduction proof by Paul lane, not deployed.

## What it is
Character GRU, hidden 96, vocab 31, 39,871 params, pure numpy CPU.
Trained 2,000 steps, seq 48, batch 1, 17.8s, $0. Seed 11, Adam lr 0.005.

## Data and licenses
Only `thomas-tiny-2026-12-28/data.txt` (6,901 chars): documented public portal/tmsteph copy,
original 3DVR mission lines, short public-domain excerpts (Dickinson, Wordsworth, Blake).
No private data. No teacher outputs from anyone. Legal distillation teachers for future work,
per RESEARCH-2026-12-28.md: Qwen / DeepSeek / Mistral / SmolLM / Phi open-weight only;
never OpenAI, Anthropic, or Google outputs. None used here.
Split: first 6,210 chars train, last 691 held out (same repeated-line distribution, weak holdout).

## Scores, benchmark v0.1 functions
- Loss avg100: 2.769 -> 0.562. Held-out loss 3.430 init -> 2.497, ppl 12.15.
- Data-vocab word rate 0.7628 (215 words, 5 samples temp 0.8). Note: dictionary is the
  training data's own vocabulary, a weaker check than an external wordlist.
- Grammar proxy 0.8325. Repeated trigram 0.0098. Unique word ratio 0.5628.
- Instruction keyword 5/5 is trivial: seed itself contains the keyword. Not evidence of
  instruction following.
- KB QA 5/8 is the separate retrieval KB benchmark, not this model. Facts live in KB.
- Generation: 5x220 chars in 0.09s CPU. Weights JSON 336,295 bytes, npz 150,772 bytes.

## Sample
"make and save money for everyone / your name, your page, your commuminect a sitrter..."
Memorized lines remix with garbled invented words. Voice toy, not an assistant.

## Honest limits
39.9k params on 6.9k repeated chars: mostly memorization, frequent non-words, no facts,
no instruction following, no reasoning. Held-out split shares repeated lines with train,
so held-out loss flatters it. Browser export `weights.json` (vocab + weights rounded to
4 decimals) verified loadable with correct shapes; no browser page built in this proof.
Rollback: delete this directory; nothing deployed, no released version overwritten.

## Reproduce
`python3 train_repro.py` in this directory. Writes npz, weights.json, results.json.
