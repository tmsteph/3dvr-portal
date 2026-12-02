#!/usr/bin/env python3
"""Read V-160HD model, firmware and program/preset selections over its documented LAN protocol."""
import argparse
import getpass
import re
import socket
import time

class RolandConnection:
    def __init__(self, sock):
        self.sock=sock
        self.telnet=bytearray()
        self.pending=bytearray()
        self.sock.settimeout(.25)

    def _feed(self, data):
        self.telnet.extend(data)
        idx=0
        while idx<len(self.telnet):
            if self.telnet[idx]!=255:
                self.pending.append(self.telnet[idx]);idx+=1;continue
            if idx+1>=len(self.telnet):break
            op=self.telnet[idx+1]
            if op==255:
                self.pending.append(255);idx+=2;continue
            if op in (251,252,253,254):
                if idx+2>=len(self.telnet):break
                opt=self.telnet[idx+2]
                if op==253:self.sock.sendall(bytes([255,251 if opt==3 else 252,opt]))
                elif op==251:self.sock.sendall(bytes([255,253 if opt in (1,3) else 254,opt]))
                idx+=3
            else:idx+=2
        del self.telnet[:idx]

    def read_until(self, marker, seconds=3):
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            index=self.pending.lower().find(marker.lower())
            if index>=0:
                cut=index+len(marker);response=bytes(self.pending[:cut]);del self.pending[:cut]
                return response
            try:chunk=self.sock.recv(4096)
            except socket.timeout:continue
            if not chunk:break
            self._feed(chunk)
            if len(self.pending)>8192: raise ValueError("Unexpected response length")
        raise TimeoutError("Expected Roland response not received")

    def login(self, password):
        self.read_until(b"Enter password:")
        self.sock.sendall(password.encode("ascii")+b"\r\n")
        self.read_until(b"Welcome to V-160HD.")

    def query(self, code, prefix):
        self.sock.sendall(code+b"\n")
        response=self.read_until(b";")
        match=re.search(prefix+rb"([^;]+);",response)
        if not match: raise ValueError("Unexpected Roland query reply")
        return match[1].decode("ascii")

    def read_state(self):
        version=self.query(b"VER;",rb"VER:V-160HD,")
        pgm=self.query(b"RQH:002100,000001;",rb"DTH:002100,")
        pst=self.query(b"RQH:002101,000001;",rb"DTH:002101,")
        if not re.fullmatch(r"[0-9A-Fa-f]{2}",pgm) or not re.fullmatch(r"[0-9A-Fa-f]{2}",pst):
            raise ValueError("Unexpected selection format")
        return {"firmware":version,"program_raw":int(pgm,16),"preset_raw":int(pst,16)}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("host");p.add_argument("--port",type=int,default=8023);a=p.parse_args()
    password=getpass.getpass("Roland LAN password: ")
    with socket.create_connection((a.host,a.port),timeout=3) as sock:
        conn=RolandConnection(sock);conn.login(password);print(conn.read_state())
if __name__=="__main__": main()
