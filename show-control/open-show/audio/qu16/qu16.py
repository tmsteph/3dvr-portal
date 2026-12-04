#!/usr/bin/env python3
"""Read or set a Qu-16 input's main LR fader over TCP MIDI."""
import argparse
import re
import socket
import time

HEADER = bytes.fromhex("f0 00 00 1a 50 11 01 00")
REQUEST = HEADER + bytes.fromhex("7f 10 00 f7")


def fader(channel, midi_channel, value):
    cc = 0xB0 + midi_channel
    return bytes([cc, 0x63, 0x20 + channel - 1, cc, 0x62, 0x17,
                  cc, 0x06, value, cc, 0x26, 0x07])


def snapshot_all(sock):
    sock.sendall(REQUEST)
    data = bytearray()
    limit = time.monotonic() + 4
    identity = re.compile(re.escape(HEADER) + rb"([\x00-\x0f])\x11\x01[\x00-\x7f]{2}\xf7")
    while len(data) < 1024 * 1024:
        remaining = limit - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("incomplete Qu-16 state")
        sock.settimeout(remaining)
        chunk = sock.recv(65536)
        if not chunk:
            raise ConnectionError("desk disconnected")
        data.extend(b for b in chunk if b < 0xF8)
        match = identity.search(data)
        if match:
            midi = match[1][0]
            end = data.find(HEADER + bytes([midi, 0x14, 0xF7]), match.end())
            if end >= 0:
                states = {}
                for channel in range(1, 17):
                    template = fader(channel, midi, 0)
                    pattern = re.escape(template[:8]) + rb"([\x00-\x7f])" + re.escape(template[9:])
                    values = re.findall(pattern, data[match.end():end])
                    states[channel] = values[-1][0] if values else None
                return midi, states
    raise ValueError("oversize console state")


def snapshot(sock, channel):
    midi, states = snapshot_all(sock)
    current = states[channel]
    if current is None:
        raise ValueError("input LR fader missing from console state")
    return midi, current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", help="console IP address")
    parser.add_argument("channel", type=int, nargs="?", choices=range(1, 17))
    parser.add_argument("--all", action="store_true", help="read all 16 inputs without writing")
    parser.add_argument("--set-raw", type=int, choices=range(128),
                        metavar="0..127", help="write a MIDI position (98 = unity)")
    args = parser.parse_args()
    if args.all and (args.channel is not None or args.set_raw is not None):
        parser.error("--all is read-only and cannot be combined with a channel or --set-raw")
    if not args.all and args.channel is None:
        parser.error("provide an input channel or --all")
    try:
        with socket.create_connection((args.host, 51325), timeout=3) as sock:
            if args.all:
                start = time.monotonic()
                _, states = snapshot_all(sock)
                elapsed = (time.monotonic() - start) * 1000
                print(f"Qu-16 LR snapshot: {elapsed:.1f} ms")
                for channel, value in states.items():
                    print(f"Input {channel:02d} LR: {value if value is not None else 'unknown'} MIDI")
                return
            midi, current = snapshot(sock, args.channel)
            print(f"Input {args.channel} LR: {current} MIDI")
            if args.set_raw is not None:
                start = time.monotonic()
                sock.sendall(fader(args.channel, midi, args.set_raw))
                _, actual = snapshot(sock, args.channel)
                elapsed = (time.monotonic() - start) * 1000
                print(f"Target {args.set_raw}, desk {actual}, write to snapshot {elapsed:.1f} ms")
                if actual != args.set_raw:
                    raise ValueError("readback mismatch")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
