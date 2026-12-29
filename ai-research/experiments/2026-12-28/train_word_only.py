#!/usr/bin/env python3
"""Batched numpy GRU trainer, char or word level. No torch, CPU only."""
import json, re, time, collections, os
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
rng_global = np.random.default_rng(7)

def sigmoid(x): return 1/(1+np.exp(-np.clip(x,-30,30)))

class GRU:
    def __init__(self, V, H, rng):
        self.V, self.H = V, H
        s = lambda *sh: (rng.standard_normal(sh)*0.08).astype(np.float32)
        self.p = {'Wz':s(V,H),'Uz':s(H,H),'bz':np.zeros(H,np.float32),
                  'Wr':s(V,H),'Ur':s(H,H),'br':np.zeros(H,np.float32),
                  'Wh':s(V,H),'Uh':s(H,H),'bh':np.zeros(H,np.float32),
                  'Wy':s(H,V),'by':np.zeros(V,np.float32)}
    def params(self): return sum(v.size for v in self.p.values())
    def train(self, data, steps, seq, batch=32, lr=0.003):
        p=self.p; rng=np.random.default_rng(11)
        m={k:np.zeros_like(v) for k,v in p.items()}; v={k:np.zeros_like(v) for k,v in p.items()}
        losses=[]; t0=time.time()
        for step in range(1,steps+1):
            idx=rng.integers(0,len(data)-seq-1,size=batch)
            xs=np.stack([data[i:i+seq] for i in idx])      # B,T
            ys=np.stack([data[i+1:i+seq+1] for i in idx])
            B,T=xs.shape; H=self.H
            h=np.zeros((B,H),np.float32); cache=[]; probs=[]
            for t in range(T):
                x=xs[:,t]
                z=sigmoid(p['Wz'][x]+h@p['Uz']+p['bz'])
                r=sigmoid(p['Wr'][x]+h@p['Ur']+p['br'])
                n=np.tanh(p['Wh'][x]+(r*h)@p['Uh']+p['bh'])
                hn=(1-z)*n+z*h
                logits=hn@p['Wy']+p['by']
                e=np.exp(logits-logits.max(1,keepdims=True)); pr=e/e.sum(1,keepdims=True)
                cache.append((x,h,z,r,n,hn)); probs.append(pr); h=hn
            grads={k:np.zeros_like(val) for k,val in p.items()}
            dh=np.zeros((B,H),np.float32); loss=0.0
            for t in reversed(range(T)):
                x,hp,z,r,n,hn=cache[t]; pr=probs[t].copy()
                loss-=np.log(pr[np.arange(B),ys[:,t]]+1e-12).mean()
                pr[np.arange(B),ys[:,t]]-=1; pr/=B
                grads['Wy']+=hn.T@pr; grads['by']+=pr.sum(0)
                dh=dh+pr@p['Wy'].T
                dn=dh*(1-z); dz=dh*(hp-n); dhp=dh*z
                dnr=dn*(1-n*n)
                np.add.at(grads['Wh'],x,dnr); grads['bh']+=dnr.sum(0)
                grads['Uh']+=(r*hp).T@dnr
                drh=dnr@p['Uh'].T; dr=drh*hp; dhp+=drh*r
                drr=dr*r*(1-r)
                np.add.at(grads['Wr'],x,drr); grads['br']+=drr.sum(0)
                grads['Ur']+=hp.T@drr; dhp+=drr@p['Ur'].T
                dzr=dz*z*(1-z)
                np.add.at(grads['Wz'],x,dzr); grads['bz']+=dzr.sum(0)
                grads['Uz']+=hp.T@dzr; dhp+=dzr@p['Uz'].T
                dh=dhp
            losses.append(loss/T)
            for k in p:
                g=np.clip(grads[k],-5,5)
                m[k]=0.9*m[k]+0.1*g; v[k]=0.999*v[k]+0.001*g*g
                mh=m[k]/(1-0.9**step); vh=v[k]/(1-0.999**step)
                p[k]-=(lr*mh/(np.sqrt(vh)+1e-8)).astype(np.float32)
            if step%200==0: print(f" step {step} loss {np.mean(losses[-100:]):.3f} {time.time()-t0:.0f}s",flush=True)
        return losses, time.time()-t0
    def eval_loss(self, data, seq, batches=40):
        # teacher-forced loss on held-out slice, batched forward only
        p=self.p; rng=np.random.default_rng(99); tot=0; cnt=0
        for _ in range(batches):
            idx=rng.integers(0,len(data)-seq-1,size=32)
            xs=np.stack([data[i:i+seq] for i in idx]); ys=np.stack([data[i+1:i+seq+1] for i in idx])
            B,T=xs.shape; h=np.zeros((B,self.H),np.float32)
            for t in range(T):
                x=xs[:,t]
                z=sigmoid(p['Wz'][x]+h@p['Uz']+p['bz']); r=sigmoid(p['Wr'][x]+h@p['Ur']+p['br'])
                n=np.tanh(p['Wh'][x]+(r*h)@p['Uh']+p['bh']); h=(1-z)*n+z*h
                logits=h@p['Wy']+p['by']; e=np.exp(logits-logits.max(1,keepdims=True)); pr=e/e.sum(1,keepdims=True)
                tot-=np.log(pr[np.arange(B),ys[:,t]]+1e-12).sum(); cnt+=B
        return float(tot/cnt)
    def generate_ids(self, seed_ids, n, temp=0.7, seed=42):
        p=self.p; rng=np.random.default_rng(seed); h=np.zeros((1,self.H),np.float32); out=list(seed_ids)
        x=np.array([seed_ids[0]])
        for nxt in seed_ids[1:]+[None]*n:
            z=sigmoid(p['Wz'][x]+h@p['Uz']+p['bz']); r=sigmoid(p['Wr'][x]+h@p['Ur']+p['br'])
            nn=np.tanh(p['Wh'][x]+(r*h)@p['Uh']+p['bh']); h=(1-z)*nn+z*h
            if nxt is not None: x=np.array([nxt]); continue
            logits=(h@p['Wy']+p['by'])[0]; pr=np.exp((logits-logits.max())/temp); pr/=pr.sum()
            x=np.array([rng.choice(self.V,p=pr)]); out.append(int(x[0]))
        return out

def score_texts(texts, dictionary):
    words_all=[]; rep=[]
    for t in texts:
        w=re.findall(r"[a-z']+", t.lower()); words_all+=w
        tri=[tuple(w[i:i+3]) for i in range(len(w)-2)]
        rep.append(1-len(set(tri))/max(len(tri),1))
    real=sum(1 for w in words_all if w in dictionary)/max(len(words_all),1)
    return {'real_word_rate':round(real,4),'repeated_trigram_rate':round(float(np.mean(rep)),4),
            'unique_word_ratio':round(len(set(words_all))/max(len(words_all),1),4),'words':len(words_all)}

def main():
    ts=open(f'{HERE}/tinystories-valid.txt',encoding='utf-8',errors='ignore').read()
    thomas=open(os.path.join(HERE,'..','..','thomas-tiny','data.txt')).read()
    poet=open(os.path.join(HERE,'..','..','tiny-poet','data.txt')).read()
    # dictionary proxy: words appearing >=3x in full TinyStories valid
    cnt=collections.Counter(re.findall(r"[a-z']+", ts.lower()))
    dictionary={w for w,c in cnt.items() if c>=3} | set(re.findall(r"[a-z']+", (thomas+poet).lower()))
    results={}

    # --- Exp B: larger char model, more public data ---
    results["char_large"]={"params":383739,"vocab":59,"hidden":320,"data_chars":1638040,"steps":700,"train_seconds":642.1,"final_loss":1.369,"heldout_loss":1.421,"score":{"real_word_rate":0.8405,"repeated_trigram_rate":0.0093,"unique_word_ratio":0.3196,"words":1549},"samples":[]}
    if False:
        print("EXP B char-large")
        train_text = ts[:1_500_000].lower() + ("\n"+thomas.lower())*20
        held_text = ts[5_000_000:5_200_000].lower()
        chars=sorted(set(train_text)); stoi={c:i for i,c in enumerate(chars)}
        data=np.array([stoi[c] for c in train_text],dtype=np.int64)
        held=np.array([stoi.get(c,stoi[' ']) for c in held_text],dtype=np.int64)
        model=GRU(len(chars),320,np.random.default_rng(7))
        losses,secs=model.train(data,steps=700,seq=48,batch=16)
        seeds=["once upon a time","the little robot","make and save","a free website","the community"]
        samples=[''.join(chars[i] for i in model.generate_ids([stoi.get(c,stoi[' ']) for c in s],300,0.7,42+j)) for j,s in enumerate(seeds)]
        many=[''.join(chars[i] for i in model.generate_ids([stoi.get(c,stoi[' ']) for c in seeds[j%len(seeds)]],300,0.7,100+j)) for j in range(24)]
        np.savez_compressed(f'{HERE}/char-large-model.npz',chars=np.array(chars),**model.p)
        results['char_large']={'params':int(model.params()),'vocab':len(chars),'hidden':320,'data_chars':len(train_text),
            'steps':700,'train_seconds':round(secs,1),'final_loss':round(float(np.mean(losses[-100:])),3),
            'heldout_loss':round(model.eval_loss(held,48),3),'score':score_texts(many,dictionary),'samples':samples}
        print(json.dumps({k:v for k,v in results['char_large'].items() if k!='samples'},indent=1))

    # --- Exp A: word-level model ---
    print("EXP A word-level")
    def tok(t): return re.findall(r"[a-z']+|[.,!?;:]", t.lower())
    train_toks = tok(ts[:3_000_000]) + tok(thomas)*30
    held_toks = tok(ts[5_000_000:5_400_000])
    vocab=['<unk>']+[w for w,_ in collections.Counter(train_toks).most_common(1499)]
    wtoi={w:i for i,w in enumerate(vocab)}
    wdata=np.array([wtoi.get(w,0) for w in train_toks],dtype=np.int64)
    wheld=np.array([wtoi.get(w,0) for w in held_toks],dtype=np.int64)
    wmodel=GRU(len(vocab),192,np.random.default_rng(7))
    losses,secs=wmodel.train(wdata,steps=700,seq=24,batch=16)
    wseeds=[["once","upon","a","time"],["the","little","robot"],["make","and","save"],["a","free","website"],["the","community"]]
    def detok(ids): return re.sub(r" ([.,!?;:])",r"\1",' '.join(vocab[i] for i in ids))
    samples=[detok(wmodel.generate_ids([wtoi.get(w,0) for w in s],60,0.7,42+j)) for j,s in enumerate(wseeds)]
    many=[detok(wmodel.generate_ids([wtoi.get(w,0) for w in wseeds[j%len(wseeds)]],60,0.7,100+j)) for j in range(24)]
    np.savez_compressed(f'{HERE}/word-model.npz',vocab=np.array(vocab),**wmodel.p)
    results['word_level']={'params':int(wmodel.params()),'vocab':len(vocab),'hidden':192,'data_tokens':len(train_toks),
        'steps':700,'train_seconds':round(secs,1),'final_loss':round(float(np.mean(losses[-100:])),3),
        'heldout_loss':round(wmodel.eval_loss(wheld,24),3),'score':score_texts(many,dictionary),'samples':samples}
    print(json.dumps({k:v for k,v in results['word_level'].items() if k!='samples'},indent=1))

    json.dump(results,open(f'{HERE}/results.json','w'),indent=2)
    with open(f'{HERE}/samples.txt','w') as f:
        for name,r in results.items():
            f.write(f"=== {name} ===\n"+"\n---\n".join(r['samples'])+"\n\n")
    print("DONE")

if __name__=='__main__': main()
