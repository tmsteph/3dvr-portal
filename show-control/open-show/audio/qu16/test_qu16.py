import socket
import threading
import unittest

from qu16 import HEADER, REQUEST, fader, snapshot, snapshot_all


class FaderTest(unittest.TestCase):
    def test_unity_command(self):
        self.assertEqual(fader(11, 0, 98), bytes.fromhex("b0 63 2a b0 62 17 b0 06 62 b0 26 07"))

    def test_read_only_snapshot(self):
        client, desk = socket.socketpair()
        self.addCleanup(client.close)
        self.addCleanup(desk.close)
        desk.settimeout(2)
        observed = []

        def reply():
            observed.append(desk.recv(100))
            desk.sendall(HEADER + bytes.fromhex("00 11 01 01 63 f7"))
            desk.sendall(fader(11, 0, 3) + HEADER + bytes.fromhex("00 14 f7"))

        worker = threading.Thread(target=reply)
        worker.start()
        try:
            self.assertEqual(snapshot(client, 11), (0, 3))
        finally:
            worker.join()
        self.assertEqual(observed, [REQUEST])

    def test_all_inputs_single_read_only_request(self):
        client, desk = socket.socketpair()
        self.addCleanup(client.close)
        self.addCleanup(desk.close)
        desk.settimeout(2)
        observed = []
        def reply():
            observed.append(desk.recv(100))
            desk.sendall(HEADER + bytes.fromhex("00 11 01 01 63 f7"))
            desk.sendall(b"".join(fader(ch, 0, ch) for ch in range(1, 16)))
            desk.sendall(HEADER + bytes.fromhex("00 14 f7"))
        worker = threading.Thread(target=reply)
        worker.start()
        try:
            midi, values = snapshot_all(client)
            self.assertEqual(midi, 0)
            self.assertEqual(values, {**{ch: ch for ch in range(1, 16)}, 16: None})
        finally:
            worker.join()
        self.assertEqual(observed, [REQUEST])
