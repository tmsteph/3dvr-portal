#!/usr/bin/env python3
"""Isolated bench demo: Qu fader/mute chase plus Roland preset selection, no program changes."""
import argparse, getpass, math, socket, threading, time, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(root/'audio'/'qu16'),str(root/'video'/'roland')]
from qu_controls import snapshot_all_controls,mute
from qu16 import fader
from roland import RolandConnection

def run(audio_host,video_host,password,seconds=12,channels=tuple(range(1,17)),stop=None):
    if not 1 <= seconds <= 20 or not channels or any(ch not in range(1,17) for ch in channels) or len(set(channels))!=len(channels):
        raise ValueError("Invalid bounded bench settings")
    stop=stop or threading.Event();errors=[]
    with socket.create_connection((audio_host,51325),timeout=3) as qs,socket.create_connection((video_host,8023),timeout=3) as rs:
        midi,levels,mutes=snapshot_all_controls(qs)
        rc=RolandConnection(rs);rc.login(password);original=rc.read_state()
        if any(levels[ch] is None or mutes[ch] is None for ch in channels):raise ValueError("Incomplete Qu starting state; no writes")
        print("Original positions and mute state:",{ch:(levels[ch],mutes[ch]) for ch in channels},flush=True)
        print("Original Roland:",original,flush=True)
        def audio():
            try:
                step=0;start=time.monotonic()
                while time.monotonic()-start<seconds and not stop.is_set():
                    commands=[]
                    for ch in channels:
                        value=round(20*(1+math.sin(step*.45-ch*.55)))
                        on=(ch-1-step)%16 in (0,1,2,3)
                        commands.extend((fader(ch,midi,value),mute(ch,midi,on)))
                    qs.sendall(b"".join(commands));step+=1;stop.wait(.6)
            except Exception as e:errors.append("Qu action "+str(e));stop.set()
            finally:
                try:
                    qs.sendall(b"".join(fader(ch,midi,levels[ch])+mute(ch,midi,mutes[ch]) for ch in channels))
                    _,a,b=snapshot_all_controls(qs)
                    if any(a[ch]!=levels[ch] or b[ch]!=mutes[ch] for ch in channels):raise RuntimeError("Qu restoration not verified")
                    print("Qu restore verified",flush=True)
                except Exception as e:errors.append("Qu restoration "+str(e));stop.set()
        def video():
            def set_preview(raw):
                rs.sendall(f"DTH:002101,{raw:02X};\n".encode("ascii"));time.sleep(.15)
                actual=int(rc.query(b"RQH:002101,000001;",rb"DTH:002101,"),16)
                if actual!=raw:raise RuntimeError("Preview readback mismatch")
                return actual
            try:
                values=(0x24,0x26,0x27);step=0;start=time.monotonic()
                while time.monotonic()-start<seconds and not stop.is_set():
                    print("Roland preview verified:",set_preview(values[step%len(values)]),flush=True)
                    step+=1;stop.wait(1.7)
            except Exception as e:errors.append("Roland action "+str(e));stop.set()
            finally:
                try:
                    set_preview(original["preset_raw"])
                    if rc.read_state()!=original:raise RuntimeError("Roland restoration not verified")
                    print("Roland restore verified; program unchanged",flush=True)
                except Exception as e:errors.append("Roland restoration "+str(e));stop.set()
        a=threading.Thread(target=audio);v=threading.Thread(target=video);a.start();v.start()
        try:a.join();v.join()
        except KeyboardInterrupt:stop.set();a.join();v.join()
        if errors:raise RuntimeError("; ".join(errors))
        print("Two-board bench demo complete; lighting controller untouched.",flush=True)
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--audio",required=True);p.add_argument("--video",required=True);p.add_argument("--seconds",type=int,default=12);p.add_argument("--channels",required=True);p.add_argument("--armed",action="store_true",help="Confirm isolated bench equipment with all outputs disconnected")
    a=p.parse_args();channels=tuple(map(int,a.channels.split(",")))
    if not a.armed:print("Dry run only. No device connections made.");return
    run(a.audio,a.video,getpass.getpass("Roland LAN password: "),a.seconds,channels)
if __name__=="__main__":main()
