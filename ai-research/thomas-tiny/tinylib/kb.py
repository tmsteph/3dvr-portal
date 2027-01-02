"""Atomic KB module: searchable, cited, deletable facts. No dependencies."""
import json, os, re
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def load(path=None):
    return json.load(open(path or os.path.join(HERE, "kb.json")))["entries"]
def search(query, entries=None, limit=3):
    words = [w for w in re.findall(r"[a-z0-9]+", query.lower()) if len(w) > 2]
    scored = []
    for e in (entries or load()):
        hay = (e["title"] + " " + e["text"]).lower()
        score = sum(hay.count(w) for w in words)
        if score: scored.append((score, e))
    return [e for _, e in sorted(scored, key=lambda x: -x[0])[:limit]]
if __name__ == "__main__":
    import sys
    for e in search(" ".join(sys.argv[1:]) or "free website"):
        print(e["title"], "-", e["text"], "[" + e["source"] + "]")
