import socket,threading,unittest
from qu16 import HEADER,REQUEST,fader
from qu_controls import snapshot_all_controls,mute
class QuControlsTest(unittest.TestCase):
    def test_fader_and_mute_snapshot(self):
        a,b=socket.socketpair();self.addCleanup(a.close);self.addCleanup(b.close)
        b.settimeout(2);seen=[]
        def reply():
            seen.append(b.recv(100))
            b.sendall(HEADER+bytes.fromhex("00 11 01 01 63 f7"))
            b.sendall(b"".join(fader(ch,0,ch)+mute(ch,0,ch%2==0) for ch in range(1,17)))
            b.sendall(HEADER+bytes.fromhex("00 14 f7"))
        worker=threading.Thread(target=reply);worker.start()
        try:
            self.assertEqual(snapshot_all_controls(a),(0,{ch:ch for ch in range(1,17)},{ch:ch%2==0 for ch in range(1,17)}))
        finally:worker.join()
        self.assertEqual(seen,[REQUEST])
    def test_mute_encoding(self):
        self.assertEqual(mute(1,0,True),bytes.fromhex("90 20 7f 90 20 00"))
        self.assertEqual(mute(16,0,False),bytes.fromhex("90 2f 3f 90 2f 00"))
