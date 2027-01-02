# 3DVR AI Research
Started Dec 28, 2026, Thomas direction: "We need an ai research segment"

## Thesis
Small, owned, personal AI. Tiny models + knowledge base + tools, running on people's own hardware or rented servers they control. Atomic libraries imported behind the scenes for an average person, Python-standard-library style.

## Research questions
1. How small can a model get and still be useful as a personal assistant?
2. What belongs in model weights vs knowledge base vs tools?
3. What training data is enough: public copy, sanitized chat with consent, personal writing?
4. Grammar/coherence: char vs word level, constrained sampling, KB-guided generation.
5. Privacy: consent, sanitization, opt-out retrain, delete-and-prove.
6. Offer: make one for a person, month test, their hardware or rented server.

## Experiments so far
- Tiny Poet, Dec 27-28: 240k char GRU, half page data, 3 min train, poetry.3dvr.tech, trials 95% to 99% real words.
- Thomas Tiny v0.1, Dec 28: 348k char GRU, public writing only, 18-entry KB, live chatbot at thomas-tiny.3dvr.tech (ask/advice/leave message).
- Model benchmarks: Kimi/DeepSeek/Qwen/GLM routing trials Dec 28.
- Tiny poetry model is experiment, not product. Personal assistants are product direction.

## Rules
- No private data without consent and sanitization. Own infrastructure for sensitive work.
- Mechanical scoring, honest limits, incomplete admitted up front.
- No dropped framing from Dec 28. Month test offers. No spend without Thomas yes.

## Update Dec 28, 2026: research, distillation, benchmarks, versioning
Full report: RESEARCH-2026-12-28.md. Benchmarks: benchmarks.py (v0.1). Changelog: CHANGELOG.md. Model card template: MODEL-CARD-TEMPLATE.md.
Naming: <Family> v<major>.<minor>[-variant]. Tiny Poet v0.1, Thomas Tiny v0.1, Story Tiny v0.2-char, Word Tiny v0.2-word.
Distillation is the big lever, legal teachers only: open-weight Apache/MIT (Qwen3, DeepSeek R1/V3.2, Mistral/Mixtral, SmolLM, Phi-4-mini) and already-distilled open datasets (TinyStories CDLA-Sharing-1.0, Cosmopedia Apache-2.0). No OpenAI/Anthropic/Google outputs for competing/general models. Alpaca cleaned CC BY-NC, avoid commercial.

### Benchmark v0.1 results, Dec 28 (24 samples, temp 0.7, same seeds)
| Model | Params | Data | Train | Real-word | Grammar proxy | Repeat trigram | Unique ratio | Held-out loss |
|---|---|---|---|---|---|---|---|---|
| Tiny Poet v0.1 | 240,426 | 2,819 chars | 196s | 0.897 | 0.875 | 0.031 | 0.168 | n/a memorized |
| Thomas Tiny v0.1 | 347,871 | 6,901 chars | 581s | 0.817 | 0.799 | 0.024 | 0.276 | n/a |
| Story Tiny v0.2-char | 383,739 | 1.64M chars TinyStories+3DVRx20 | 642s | 0.841 | 0.842 | 0.009 | 0.320 | 1.421 |
| Word Tiny v0.2-word | 1,264,668 | 706k tokens TinyStories+3DVRx30 | 405s | 0.952 | 0.869 | 0.028 | 0.232 | 3.395/word |

KB QA retrieval: 5/8 on Thomas Tiny KB v1 (misses: subdomain, who is Thomas, stagehand routing). Fix routing, not model.
Verdict: Word Tiny v0.2-word is best new model. Word-level guarantees mostly real words, mission voice samples coherent. Char models undertrained on bigger data at CPU budget; memorized tiny data scores deceptively high on real-word but repeats.
Next experiments: train Word Tiny longer (3-5k steps, rented GPU or overnight CPU), Cosmopedia stories slice, oasst1 assistant shape, own distillation data from legal open teacher, KB routing fix to 8/8, instruction-format training data, then Thomas Tiny v0.2 on word architecture.


## Monorepo home (Dec 28, 2026)
Thomas: keep tiny models in the portal monorepo so we do not forget them. This `ai-research/` tree is the source of truth.

- `tiny-poet/` Tiny Poet v0.1 training + site source. Live: https://poetry.3dvr.tech/
- `thomas-tiny/` Thomas Tiny v0.1 training, `tinylib/` atomic library, KB, chatbot site source, message server. Live: https://thomas-tiny.3dvr.tech/
- `experiments/2026-12-28/` Story Tiny / Word Tiny training scripts, results, model cards.
- `experiments/paul-repro-2026-12-28/` Paul reproduction proof.
- `benchmarks.py` benchmark v0.1. Tests: `python3 -m unittest discover -s ai-research/tests -v` from repo root.
- Browser `weights.json` files are committed (small, they are the live artifact). Large `.npz` checkpoints are gitignored; see `WEIGHTS.md` for hashes and where they live.
- Live sites still serve from Hetzner static dirs; this move changes no deploy. Deploy = copy `site/` contents to the Hetzner dir after review, verify live, keep rollback copy.
- No private data, no secrets. Public/sanitized training data only, consent rules above.
