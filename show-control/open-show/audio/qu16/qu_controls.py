import re,socket,time
from qu16 import HEADER,REQUEST,fader
def snapshot_all_controls(sock):
    sock.sendall(REQUEST);data=bytearray();end=time.monotonic()+4
    ident=re.compile(re.escape(HEADER)+rb"([\x00-\x0f])\x11\x01[\x00-\x7f]{2}\xf7")
    while len(data)<1024*1024 and time.monotonic()<end:
        sock.settimeout(max(.05,end-time.monotonic()))
        chunk=sock.recv(65536)
        if not chunk:raise ConnectionError("Desk disconnected")
        data.extend(v for v in chunk if v<0xf8)
        match=ident.search(data)
        if not match:continue
        midi=match[1][0];stop=data.find(HEADER+bytes([midi,0x14,0xf7]),match.end())
        if stop<0:continue
        body=data[match.end():stop];levels={};mutes={}
        for ch in range(1,17):
            template=fader(ch,midi,0);pattern=re.escape(template[:8])+rb"([\x00-\x7f])"+re.escape(template[9:])
            values=re.findall(pattern,body);levels[ch]=values[-1][0] if values else None
            note=bytes([0x90+midi,0x20+ch-1])
            values=re.findall(re.escape(note)+rb"([\x01-\x7f])",body)
            mutes[ch]=values[-1][0]>=0x40 if values else None
        return midi,levels,mutes
    raise TimeoutError("Incomplete state")
def mute(ch,midi,on):
    status=0x90+midi;note=0x20+ch-1
    return bytes([status,note,0x7f if on else 0x3f,status,note,0])
