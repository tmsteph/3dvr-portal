# Tiny models, community posts draft
Prepped Dec 28, 2026. NOT posted. Thomas exact approval required for each venue.
Thomas words: "Ping the open source community, get them excited"

Facts to use, verified Dec 28:
- Tiny Poet: poetry.3dvr.tech, 240,426 params char GRU, trained ~3 min CPU on 2,819 chars (half page: Blake/Dickinson/Wordsworth excerpts + 3DVR mission lines), whole model runs in browser, int8 weights 321KB, no server/tracking. Trials: 95% to 99% real words with lower temp + dictionary filter. Presets Calm/Balanced/Wild.
- Thomas Tiny: thomas-tiny.3dvr.tech, 347,871 params, public writing only, 18-entry cited knowledge base, ask/advice/leave message, honest when fact not in dataset.
- Direction: tiny personal models + KB + tools, atomic libraries imported behind scenes, own hardware or rented server, distillation datasets big, month test offers later. Incomplete, grammar imperfect, first attempt.

## Critical rule warning, all venues
Hacker News, r/LocalLLaMA, and r/opensource all ban primarily LLM-generated post text. Thomas must rewrite in his own words before posting. These drafts are talking points, not copy-paste. Posting AI-written text as his own risks removal/ban. Also no asking friends for upvotes.

## 1. GitHub repo README / discussion
Prereq: publish tinylib repo with OSI license file (MIT recommended), train.py, kb module, weights, data sources listed. No repo public yet, verified Dec 28 local package only.
Title idea: tinylib, tiny personal models with a knowledge base
Draft points: what it is, numbers above, run in browser, train in minutes CPU, model=voice KB=facts, honest limits, roadmap distillation/word-level/own hardware, ask: datasets with clean licenses, grammar-constrained sampling ideas, collaborators.
Risk: low, own repo. Discussion post needs repo first.

## 2. Hacker News Show HN
Rules checked Dec 28: must be own work, tryable now, non-trivial not quickly-generated one-off, no landing/waitlist/blog, be around to discuss, no upvote solicitation, no generated text, new accounts may be restricted from Show HN in 2026.
Title: Show HN: Tiny poetry model that runs entirely in your browser
Body points Thomas rewrites: trained 240k model in 3 min on half page, whole model in browser, link, honest incomplete/grammar, bigger idea tiny personal assistant + KB, ask what datasets/distillation approaches people recommend.
Risk: HIGH if account new or text AI-written. Wait until repo public and Thomas can sit in thread 3-4 hours. Recommended not first.

## 3. Reddit r/LocalLLaMA
Rules: self-promo <=10% content, disclose affiliation, Resources/I Built A Thing flair never News, no sensational title, no affiliate links, LLM-generated copy banned, search first, specs in post.
Title: I trained a 240k-param char model in 3 minutes, it runs in the browser [disclosure: my project]
Body points: specs, data, trials numbers, links, honest limits, distillation question, ask dataset recommendations.
Risk: medium. Needs account history/karma in sub, Thomas own words. Best technical audience fit.

## 4. Reddit r/opensource
Rules: promo <10%, Promotional flair, linked code MUST have OSI license file, AI-generated content ban-worthy, no drive-by, engage in discussion.
Title: Tiny personal models as atomic libraries, first experiments, looking for collaborators
Body points: philosophy own hardware, repo link once licensed, demos, honest limits, ask collaborators.
Risk: medium-high until repo + MIT license public. Do not post before that.

## 5. Threads / Facebook
Own accounts, low rule risk, exact approval still required.
Draft: Made a tiny poetry model, runs completely in your browser, trained in 3 minutes on half a page of text. Poems incomplete, grammar imperfect, first attempt training our own model. Bigger idea tiny personal models with knowledge base on your own hardware. poetry.3dvr.tech and thomas-tiny.3dvr.tech
Risk: low. Good first ping while repo is prepared.

## Recommended order
1. Threads/Facebook first, own audience, today after Thomas approval.
2. Publish GitHub tinylib with MIT license.
3. r/LocalLLaMA, Thomas rewrites, specs forward.
4. r/opensource after repo licensed.
5. Show HN last, when Thomas can stay in thread and account eligible.
