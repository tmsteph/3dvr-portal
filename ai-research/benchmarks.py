#!/usr/bin/env python3
"""3DVR Tiny Benchmark v0.1 - mechanical, honest, small.
Scores: real-word rate, grammar proxy (function-word + sentence shape),
repetition, KB QA (retrieval), simple instruction keyword hit, size/latency.
Held-out perplexity is recorded at train time in results.json.
"""
import json, re, time, os, collections
HERE=os.path.dirname(os.path.abspath(__file__))
FUNC=set("the a an and or but if then of to in on for with is are was were be it its this that i you he she we they my your his her our their not no yes do does can will would".split())

def grammar_proxy(texts):
    scores=[]
    for t in texts:
        w=re.findall(r"[a-z']+",t.lower())
        if len(w)<5: scores.append(0); continue
        func=sum(1 for x in w if x in FUNC)/len(w)          # ~0.35-0.5 natural
        func_score=max(0,1-abs(func-0.42)/0.42)
        avg_len=sum(len(x) for x in w)/len(w)               # ~4-5 natural
        len_score=max(0,1-abs(avg_len-4.5)/4.5)
        scores.append(0.6*func_score+0.4*len_score)
    return round(float(sum(scores)/max(len(scores),1)),4)

def kb_qa(kb_path):
    kb=json.load(open(kb_path))['entries']
    tests=[("how much is a subdomain","$5"),("free website how fast","minute"),
           ("who is thomas","Thomas Stephens"),("stagehand page","Stagehand"),
           ("contact email","3dvrtech@gmail.com"),("guarantee income","does not guarantee"),
           ("what is the mission","make and save money"),("own hardware assistant","own hardware")]
    passed=0; detail=[]
    for q,expect in tests:
        qw=set(re.findall(r"[a-z']+",q))
        best=max(kb,key=lambda e: len(qw & set(re.findall(r"[a-z']+",(e['title']+' '+e['text']).lower()))))
        ok=expect.lower() in (best['title']+' '+best['text']).lower()
        passed+=ok; detail.append({'q':q,'hit':best['id'],'pass':bool(ok)})
    return {'kb_qa_pass':f"{passed}/{len(tests)}",'detail':detail}

def instruction_score(texts_by_prompt):
    # simple: prompt asks include a word; check presence
    checks=[("community","community"),("money","money"),("website","website"),("farm","farm"),("assistant","assistant")]
    hits=sum(1 for (kw,_),t in zip(checks,texts_by_prompt) if kw in t.lower())
    return f"{hits}/{len(checks)}"

if __name__=='__main__':
    print(json.dumps(kb_qa(os.path.join(HERE,'thomas-tiny','kb.json')),indent=1))
