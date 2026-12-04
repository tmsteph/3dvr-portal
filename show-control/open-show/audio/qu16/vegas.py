#!/usr/bin/env python3
"""Rehearsal-only Qu-16 Vegas motion: bounded, selected inputs, restore afterward."""
import argparse
import math
import socket
import time
from qu16 import fader, snapshot_all

def wave_value(step, channel, maximum):
    return round(maximum * (1 + math.sin(step * math.tau / 12 - channel * .55)) / 2)

def run(sock, channels, duration, max_raw, interval=.15):
    midi, states = snapshot_all(sock)
    originals = {ch: states[ch] for ch in channels}
    if any(value is None for value in originals.values()):
        raise ValueError("Selected fader state missing; no changes made")
    print("Original positions:", originals, flush=True)
    started = time.monotonic()
    step = 0
    try:
        while time.monotonic() - started < duration:
            sock.sendall(b"".join(fader(ch, midi, wave_value(step, ch, max_raw)) for ch in channels))
            step += 1
            time.sleep(interval)
    finally:
        print("Restoring original positions...", flush=True)
        sock.sendall(b"".join(fader(ch, midi, raw) for ch, raw in originals.items()))
        _, restored = snapshot_all(sock)
        mismatches = {ch: (raw, restored[ch]) for ch, raw in originals.items() if restored[ch] != raw}
        print("Restored:", {ch: restored[ch] for ch in channels}, flush=True)
        if mismatches:
            raise RuntimeError(f"RESTORE NOT VERIFIED: {mismatches}; restore manually")
    return originals

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host")
    parser.add_argument("--channels", required=True, help="comma-separated, explicitly selected unpatched inputs 1-16")
    parser.add_argument("--seconds", type=float, default=3)
    parser.add_argument("--max-raw", type=int, default=40)
    parser.add_argument("--armed", action="store_true", help="only after verifying selected channels are unused and outputs isolated")
    args = parser.parse_args()
    try:
        channels = sorted({int(ch) for ch in args.channels.split(",")})
    except ValueError:
        parser.error("invalid channel list")
    if not channels or any(ch not in range(1,17) for ch in channels):
        parser.error("select inputs 1-16")
    if not 0 < args.seconds <= 5 or not 0 <= args.max_raw <= 60:
        parser.error("duration must be >0 and <=5 seconds; raw maximum 0-60")
    if not args.armed:
        print("Simulation only; no connection made.")
        print("Selected channels:", channels, "duration:", args.seconds, "maximum:", args.max_raw)
        for step in range(12):
            print(step, [wave_value(step,ch,args.max_raw) for ch in channels])
        return
    with socket.create_connection((args.host,51325), timeout=3) as sock:
        run(sock,channels,args.seconds,args.max_raw)

if __name__ == "__main__":
    main()
