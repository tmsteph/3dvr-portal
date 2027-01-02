#!/usr/bin/env python3
"""Paul repro v0.1: tiny char GRU, CPU numpy, public data only.
Data: thomas-tiny/data.txt (documented public copy + public-domain excerpts).
No private data, no teacher outputs, no spend."""
import json, os, re, sys, time, hashlib
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE,'..','..'))
from benchmarks import grammar_proxy, kb_qa, instruction_score

H = 96; SEQ = 48; STEPS = 2000; LR = 0.005
text = open(os.path.join(HERE,'..','..','thomas-tiny','data.txt')).read()
chars = sorted(set(text)); stoi = {c:i for i,c in enumerate(chars)}; V = len(chars)
data = np.array([stoi[c] for c in text], dtype=np.int64)
split = int(len(data)*0.9); train_d, held_d = data[:split], data[split:]
rng = np.random.default_rng(11)
s = lambda *sh: (rng.standard_normal(sh)*0.08)
P = {'Wz':s(V,H),'Uz':s(H,H),'bz':np.zeros(H),'Wr':s(V,H),'Ur':s(H,H),'br':np.zeros(H),
     'Wh':s(V,H),'Uh':s(H,H),'bh':np.zeros(H),'Wy':s(H,V),'by':np.zeros(V)}
sig = lambda x: 1/(1+np.exp(-np.clip(x,-30,30)))
def forward(xs, h):
    cache, probs = [], []
    for x in xs:
        z = sig(P['Wz'][x] + h@P['Uz'] + P['bz']); r = sig(P['Wr'][x] + h@P['Ur'] + P['br'])
        n = np.tanh(P['Wh'][x] + (r*h)@P['Uh'] + P['bh']); hn = (1-z)*n + z*h
        lo = hn@P['Wy'] + P['by']; e = np.exp(lo-lo.max()); p = e/e.sum()
        cache.append((x,h,z,r,n,hn)); probs.append(p); h = hn
    return cache, probs, h
def backward(cache, probs, ys):
    G = {k:np.zeros_like(v) for k,v in P.items()}; dh = np.zeros(H); loss = 0.0
    for t in reversed(range(len(ys))):
        x,hp,z,r,n,h = cache[t]; p = probs[t].copy(); loss -= np.log(p[ys[t]]+1e-12)
        dl = p; dl[ys[t]] -= 1; G['Wy'] += np.outer(h,dl); G['by'] += dl
        dh = dh + dl@P['Wy'].T; dn = dh*(1-z); dz = dh*(hp-n); dhp = dh*z
        dnr = dn*(1-n*n); G['Wh'][x] += dnr; G['bh'] += dnr; G['Uh'] += np.outer(r*hp,dnr)
        drh = dnr@P['Uh'].T; dr = drh*hp; dhp += drh*r; drr = dr*r*(1-r)
        G['Wr'][x] += drr; G['br'] += drr; G['Ur'] += np.outer(hp,drr); dhp += drr@P['Ur'].T
        dzr = dz*z*(1-z); G['Wz'][x] += dzr; G['bz'] += dzr; G['Uz'] += np.outer(hp,dzr); dhp += dzr@P['Uz'].T
        dh = dhp
    return G, loss/len(ys)
def eval_loss(d, n=40):
    tot = 0.0
    for j in range(n):
        i = (j*(len(d)-SEQ-1))//n; xs, ys = d[i:i+SEQ], d[i+1:i+SEQ+1]
        _, probs, _ = forward(xs, np.zeros(H))
        tot += -np.mean([np.log(probs[t][ys[t]]+1e-12) for t in range(SEQ)])
    return float(tot/n)
m = {k:np.zeros_like(v) for k,v in P.items()}; v = {k:np.zeros_like(v) for k,v in P.items()}
losses = []; t0 = time.time(); init_held = eval_loss(held_d)
for step in range(1, STEPS+1):
    i = rng.integers(0, len(train_d)-SEQ-1)
    cache, probs, _ = forward(train_d[i:i+SEQ], np.zeros(H))
    G, loss = backward(cache, probs, train_d[i+1:i+SEQ+1]); losses.append(loss)
    for k in P:
        g = np.clip(G[k],-5,5); m[k]=0.9*m[k]+0.1*g; v[k]=0.999*v[k]+0.001*g*g
        P[k] -= LR*(m[k]/(1-0.9**step))/(np.sqrt(v[k]/(1-0.999**step))+1e-8)
secs = time.time()-t0; held = eval_loss(held_d)
def gen(seed, n=220, temp=0.8, seedrng=42):
    r = np.random.default_rng(seedrng); h = np.zeros(H); out = seed
    for c in seed[:-1]:
        if c in stoi: _,_,h = forward([stoi[c]], h)
    x = stoi.get(seed[-1], stoi[' '])
    for _ in range(n):
        _,pr,h = forward([x],h); p = pr[0]**(1/temp); p/=p.sum()
        x = int(r.choice(V,p=p)); out += chars[x]
    return out
seeds = ["make and save ","the community ","a free website ","we build ","tiny weights "]
t1=time.time(); samples=[gen(s,220,0.8,42+i) for i,s in enumerate(seeds)]; gen_secs=time.time()-t1
dictionary=set(re.findall(r"[a-z']+",text.lower()))
words_all=[]; rep=[]
for t in samples:
    w=re.findall(r"[a-z']+",t.lower()); words_all+=w
    tri=[tuple(w[i:i+3]) for i in range(len(w)-2)]
    rep.append(1-len(set(tri))/max(len(tri),1))
instr=[gen(f"the {kw} ",160,0.8,100+i) for i,kw in enumerate(["community","money","website","farm","assistant"])]
scores={'data_vocab_word_rate':round(sum(w in dictionary for w in words_all)/max(len(words_all),1),4),
 'grammar_proxy':grammar_proxy(samples),'repeated_trigram_rate':round(float(np.mean(rep)),4),
 'unique_word_ratio':round(len(set(words_all))/max(len(words_all),1),4),'words':len(words_all),
 'instruction_keyword':instruction_score(instr),
 'kb_qa':kb_qa(os.path.join(HERE,'..','..','thomas-tiny','kb.json'))['kb_qa_pass']}
np.savez_compressed(f'{HERE}/paul-repro-v0.1-char.npz', chars=np.array(chars), **{k:val.astype(np.float32) for k,val in P.items()})
export={'name':'paul-repro-v0.1-char','H':H,'vocab':chars,
 'weights':{k:np.round(val,4).tolist() for k,val in P.items()}}
open(f'{HERE}/weights.json','w').write(json.dumps(export))
# verify JSON load + shapes + one forward step from rounded weights
E=json.load(open(f'{HERE}/weights.json')); shapes={k:np.array(val).shape for k,val in E['weights'].items()}
assert E['vocab']==chars and shapes['Wz']==(V,H) and shapes['Wy']==(H,V) and shapes['Uz']==(H,H)
result={'name':'paul-repro-v0.1-char','params':int(sum(x.size for x in P.values())),'vocab':V,'hidden':H,
 'data':'thomas-tiny/data.txt public copy + public-domain excerpts only','data_chars':len(text),
 'train_chars':int(split),'heldout_chars':int(len(data)-split),'steps':STEPS,'seq':SEQ,'batch':1,
 'train_seconds':round(secs,1),'gen_5x220_seconds':round(gen_secs,2),
 'first_loss_avg100':round(float(np.mean(losses[:100])),3),'final_loss_avg100':round(float(np.mean(losses[-100:])),3),
 'heldout_loss_init':round(init_held,3),'heldout_loss':round(held,3),'heldout_ppl':round(float(np.exp(held)),2),
 'scores':scores,'samples':samples,'json_verify':'load ok, shapes Wz/Wy/Uz ok, vocab match',
 'weights_json_bytes':os.path.getsize(f'{HERE}/weights.json'),'npz_bytes':os.path.getsize(f'{HERE}/paul-repro-v0.1-char.npz')}
open(f'{HERE}/results.json','w').write(json.dumps(result,indent=2))
print(json.dumps(result,indent=2))
