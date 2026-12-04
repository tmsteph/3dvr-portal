#!/usr/bin/env python3
"""OpenShow local-only Qu-16 browser bridge. Never expose on a public interface."""
import argparse, json, secrets, socket, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from qu16 import fader, snapshot_all
from vegas import wave_value

def build_server(host, port, open_socket=socket.create_connection):
    token=secrets.token_urlsafe(32)
    lock=threading.Lock()
    stop=threading.Event()
    page=Path(__file__).with_name("bridge.html").read_text()
    def connect():
        return open_socket((host,51325),timeout=3)
    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, body, content_type="application/json"):
            payload=body.encode() if isinstance(body,str) else json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type",content_type)
            self.send_header("Content-Length",str(len(payload)))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Content-Security-Policy","default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(payload)
        def authorized(self):
            return self.headers.get("Host")==allowed and self.headers.get("X-OpenShow-Token")==token and self.headers.get("Origin",f"http://{allowed}")==f"http://{allowed}"
        def do_GET(self):
            if self.headers.get("Host")!=allowed:
                self.reply(403,{"error":"Use the loopback address"});return
            if self.path=="/":
                self.reply(200,page.replace("__TOKEN__",token),"text/html; charset=utf-8");return
            self.reply(404,{"error":"Not found"})
        def do_POST(self):
            if not self.authorized():
                self.reply(403,{"error":"Local session required"});return
            if self.path=="/api/stop":
                stop.set();self.reply(200,{"stopping":True});return
            if self.path not in ("/api/snapshot","/api/fader","/api/vegas"):
                self.reply(404,{"error":"Not found"});return
            try:
                n=int(self.headers.get("Content-Length","0"))
                if not 0<n<=2048: raise ValueError("Invalid request size")
                data=json.loads(self.rfile.read(n))
                if not isinstance(data,dict): raise ValueError("Invalid request")
                if self.path!="/api/snapshot" and data.get("armed") is not True: raise ValueError("Hardware not armed")
                if self.path=="/api/fader":
                    ch,raw=data.get("channel"),data.get("raw")
                    if type(ch) is not int or ch not in range(1,17) or type(raw) is not int or raw not in range(128): raise ValueError("Invalid fader")
                if self.path=="/api/vegas":
                    seconds=data.get("seconds",5)
                    if type(seconds) is not int or seconds not in (5,15,30,60): raise ValueError("Choose 5, 15, 30 or 60 seconds")
                    channels=data.get("channels")
                    if not isinstance(channels,list) or not channels or any(type(ch) is not int or ch not in range(1,17) for ch in channels) or len(set(channels))!=len(channels): raise ValueError("Select distinct channels 1-16")
                if not lock.acquire(blocking=False):
                    self.reply(409,{"error":"Desk busy"});return
                try:
                    if self.path=="/api/vegas": stop.clear()
                    with connect() as sock:
                        midi,states=snapshot_all(sock)
                        if self.path=="/api/fader":
                            if states[ch] is None: raise ValueError("Fader state unknown; no write")
                            sock.sendall(fader(ch,midi,raw))
                            _,states=snapshot_all(sock)
                            if states[ch]!=raw: raise ValueError("Fader readback mismatch")
                        elif self.path=="/api/vegas":
                            originals={ch:states[ch] for ch in channels}
                            if any(v is None for v in originals.values()): raise ValueError("Missing starting positions; no write")
                            start=time.monotonic();step=0
                            try:
                                while time.monotonic()-start<seconds and not stop.is_set():
                                    sock.sendall(b"".join(fader(ch,midi,wave_value(step,ch,40)) for ch in channels))
                                    step+=1
                                    stop.wait(.3)
                            finally:
                                sock.sendall(b"".join(fader(ch,midi,raw) for ch,raw in originals.items()))
                                _,states=snapshot_all(sock)
                                if any(states[ch]!=v for ch,v in originals.items()): raise RuntimeError(f"Restore not verified. Original values: {originals}")
                        self.reply(200,{"states":states})
                finally:
                    lock.release()
            except Exception as exc:
                self.reply(400,{"error":str(exc)})
    server=ThreadingHTTPServer(("127.0.0.1",port),Handler)
    allowed=f"127.0.0.1:{server.server_port}"
    return server,token

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("desk",help="Qu-16 IP address")
    p.add_argument("--port",type=int,default=8764)
    a=p.parse_args()
    server,_=build_server(a.desk,a.port)
    print(f"OpenShow: http://127.0.0.1:{a.port}/ (local only)",flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: server.server_close()
if __name__=="__main__": main()
