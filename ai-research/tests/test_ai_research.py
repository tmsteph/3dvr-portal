import json, os, sys, unittest
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "thomas-tiny"))
import benchmarks
from tinylib import kb

class TestTinyModels(unittest.TestCase):
    def test_kb_search(self):
        hits = kb.search("free website subdomain", entries=kb.load(os.path.join(ROOT,"thomas-tiny","kb.json")))
        self.assertTrue(hits)
    def test_benchmark_kb_qa(self):
        r = benchmarks.kb_qa(os.path.join(ROOT,"thomas-tiny","site","kb.json"))
        self.assertIn("/", r["kb_qa_pass"])
    def test_grammar_proxy(self):
        self.assertGreater(benchmarks.grammar_proxy(["the community helps people make and save money together every day"]), 0)
    def test_browser_weights_parse(self):
        for rel in ["tiny-poet/site/weights.json","thomas-tiny/site/weights.json"]:
            d=json.load(open(os.path.join(ROOT,rel)))
            self.assertIn("chars", d); self.assertIn("weights", d)
    def test_site_sources_exist(self):
        for rel in ["tiny-poet/site/index.html","thomas-tiny/site/index.html","thomas-tiny/site/kb.json","thomas-tiny/message_server.py"]:
            self.assertTrue(os.path.exists(os.path.join(ROOT,rel)), rel)
    def test_no_dropped_framing(self):
        for base,_,files in os.walk(ROOT):
            for f in files:
                if f.endswith((".md",".txt",".py",".html")):
                    self.assertNotIn("daugh"+"ter", open(os.path.join(base,f),errors="ignore").read().lower(), f)

if __name__ == "__main__":
    unittest.main()
