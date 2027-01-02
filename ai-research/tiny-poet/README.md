# Tiny Poetry Model, 2026-12-27

Thomas chose a tiny poetry model test after the screenshot story of agents training a 600k-parameter model on their own poetry.

## What it is
- Character-level GRU neural network, pure numpy, CPU only. No torch, no GPU, no spend.
- 240,426 parameters, hidden size 256, vocab 42 characters.
- Trained 2,500 steps, sequence length 64, on this VM in 195.7 seconds.
- Loss: 2.63 (first 100 steps avg) to 0.156 (last 100 steps avg). See training-log.json.
- Checkpoint model.npz is 874 KB. Generation verified fresh from checkpoint.

## Data source note
data.txt (2,819 chars) contains only:
- Short public-domain excerpts: Blake (Tyger, Auguries of Innocence), Dickinson (Hope, Because I could not stop), Wordsworth (Daffodils).
- Original mission lines written for this test from Thomas public phrases: make and save money for everyone, free website instantly, community, farm, stagehands, private assistant, own device.
- NO private memory, chats, emails, or family details. Live at https://poetry.3dvr.tech/ ; site source in `site/`. Monorepo copy scrubbed of dropped Dec 28 framing in text files; live browser weights unchanged.

Honest limit: data is tiny, so the model mostly memorizes and remixes lines. That is the point of the test, a tiny model that sings our songs, not a smart model.

## Run it
```
python3 train.py --generate "she sings of " --chars 300 --temp 0.9
python3 train.py --steps 2500   # retrain from scratch
```

## Scale to a personal model later
1. Retrieval first: keep knowledge in files the assistant can search, cited and deletable. A tiny model cannot hold a life.
2. Consent and scope: Thomas picks exactly what text trains, per source, revocable. Private data only on own infrastructure, never uploaded.
3. Bigger base, small adapter: fine-tune a small open model (LoRA) on chosen writing for voice, keep facts in retrieval.
4. Evaluate mechanically: held-out prompts, privacy leak tests, delete-and-retrain path proven before any real data goes in.
