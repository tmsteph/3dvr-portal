#!/usr/bin/env python3
"""Thomas Tiny message drop. Stdlib only, localhost behind Caddy.
Stores JSONL at /srv/thomas-messages/messages.jsonl (outside web root).
Rate limit per IP, honeypot, length caps. No email route on this box;
Peter reads the file over SSH."""
import json, os, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from collections import defaultdict, deque

STORE = "/srv/thomas-messages/messages.jsonl"
hits = defaultdict(deque)  # ip -> timestamps

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def reply(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("X-Robots-Tag", "noindex")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def do_POST(self):
        if self.path != "/api/message":
            return self.reply(404, {"ok": False, "error": "not found"})
        ip = self.headers.get("X-Forwarded-For", self.client_address[0]).split(",")[0].strip()
        now = time.time()
        q = hits[ip]
        while q and q[0] < now - 3600:
            q.popleft()
        if len(q) >= 5:
            return self.reply(429, {"ok": False, "error": "Too many messages this hour. Email 3dvrtech@gmail.com instead."})
        try:
            n = int(self.headers.get("Content-Length", 0))
            if n <= 0 or n > 8192:
                return self.reply(413, {"ok": False, "error": "Message too large."})
            data = json.loads(self.rfile.read(n))
        except Exception:
            return self.reply(400, {"ok": False, "error": "Bad request."})
        if data.get("website"):  # honeypot
            return self.reply(200, {"ok": True})
        name = str(data.get("name", ""))[:80].strip()
        contact = str(data.get("contact", ""))[:120].strip()
        message = str(data.get("message", ""))[:1000].strip()
        if not message:
            return self.reply(400, {"ok": False, "error": "Write a message first."})
        if message.count("http") > 2:
            return self.reply(400, {"ok": False, "error": "Too many links. Email 3dvrtech@gmail.com instead."})
        os.makedirs(os.path.dirname(STORE), exist_ok=True)
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "name": name, "contact": contact, "message": message, "ip": ip}
        with open(STORE, "a") as f:
            f.write(json.dumps(rec) + "\n")
        q.append(now)
        return self.reply(200, {"ok": True})

if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8891), H).serve_forever()
