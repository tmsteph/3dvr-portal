# Thomas Tiny v1, 2026-12-28

Thomas direction Dec 28: "Make one for me and if it goes well start offering to make them for others. Then eventually we will have assistants running on people's own hardware or rented servers."

Personal tiny model + knowledge base, packaged as an atomic library prototype (`tinylib`): import the pieces, assemble your system, behind the scenes for an average person.

## Live demo
https://thomas-tiny.3dvr.tech/ — chatbot, client-side JS inference, cited KB, leave-a-message form. Sibling: Tiny Poet at https://poetry.3dvr.tech/ . Site source in `site/`, message drop in `message_server.py` (stdlib, localhost behind Caddy, JSONL outside web root).

## Architecture
- Model holds voice: character GRU, pure numpy, CPU only, no GPU, no spend.
- Knowledge base holds facts: `kb.json`, searchable (`tinylib/kb.py`), each entry cited to a source URL and deletable by removing the object. Facts are never baked into weights.
- Browser demo: int8-quantized `weights.json`, dequantized in JS. No server process, no tracking.

## Training data, exact sources (public/sanitized only)
`data.txt` (~6,900 chars) is short curated lines derived only from:
- https://portal.3dvr.tech/ public copy (fetched Dec 28, 2026)
- https://portal.3dvr.tech/community/ public copy
- https://portal.3dvr.tech/make-money/ public copy
- https://tmsteph.com/ public copy
- Original 3DVR mission lines from the Dec 27 tiny poetry test (make/save money, free website instantly, $5/mo subdomain, nobody leaves for inability to pay, month test)
- Short public-domain excerpts: Dickinson (Hope), Wordsworth (Daffodils), Blake (Auguries of Innocence)
NO private memory, chats, email, family, money, or Kristin/Ori details. Dropped framing removed Dec 28.

## Run it
```
python3 train.py --steps 4000
python3 train.py --generate "make and save " --chars 300 --temp 0.8
python3 -m tinylib.kb "free website subdomain"
python3 export_weights.py   # writes site/weights.json (needs local model.npz, see ../WEIGHTS.md)
```

## Honest limits
Data is tiny and repeated, so the model mostly memorizes and remixes lines, letter by letter. It is a voice toy and a packaging proof, not a smart assistant. Real answers come from the KB. Held-out prompt samples in samples.txt.

## Offer plan (later, nobody offered yet)
- One-month test per person (Thomas principle): clear deliverable, reconsider if not done.
- Consent first, sanitized data only: person picks exactly what text trains, private details stripped, opt-out means retrain without them.
- Runs on the person's own hardware or a small rented server they control; keys and data stay theirs.
- Start public copy, crew chat only with crew consent.
- No outreach made Dec 28. Thomas approves any offer exact text first.
