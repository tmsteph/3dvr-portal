import json, threading, unittest, urllib.request, urllib.error
from unittest.mock import Mock, patch
from bridge import build_server
from qu16 import fader

class BridgeTest(unittest.TestCase):
    def test_local_gate_and_readback(self):
        fake=Mock()
        fake.__enter__=Mock(return_value=fake)
        fake.__exit__=Mock(return_value=False)
        with patch("bridge.snapshot_all", side_effect=[(0,{11:0}),(0,{11:40})]):
            server,token=build_server("192.0.2.10",0,open_socket=Mock(return_value=fake))
            thread=threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            root=f"http://127.0.0.1:{server.server_port}"
            def request(path,data,authorized=True):
                headers={"Content-Type":"application/json"}
                if authorized: headers["X-OpenShow-Token"]=token
                return urllib.request.urlopen(urllib.request.Request(root+path,data=json.dumps(data).encode(),headers=headers),timeout=3)
            try:
                with self.assertRaises(urllib.error.HTTPError) as denied:
                    request("/api/fader",{"channel":11,"raw":40,"armed":True},False)
                self.assertEqual(denied.exception.code,403)
                denied.exception.close()
                with self.assertRaises(urllib.error.HTTPError) as denied:
                    request("/api/fader",{"channel":11,"raw":40,"armed":False})
                self.assertEqual(denied.exception.code,400)
                denied.exception.close()
                fake.sendall.assert_not_called()
                with request("/api/fader",{"channel":11,"raw":40,"armed":True}) as reply:
                    self.assertEqual(json.load(reply)["states"],{"11":40})
                fake.sendall.assert_called_once_with(fader(11,0,40))
            finally:
                server.shutdown();server.server_close();thread.join()
