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

    def test_vegas_rejects_invalid_duration_before_connect(self):
        connector=Mock()
        server,token=build_server("192.0.2.10",0,open_socket=connector)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        root=f"http://127.0.0.1:{server.server_port}"
        try:
            for seconds in [0,6,120,30.0,"30",True,None]:
                with self.subTest(seconds=seconds):
                    request=urllib.request.Request(root+"/api/vegas",
                        data=json.dumps({"channels":[1],"armed":True,"seconds":seconds}).encode(),
                        headers={"Content-Type":"application/json","X-OpenShow-Token":token})
                    with self.assertRaises(urllib.error.HTTPError) as denied:
                        urllib.request.urlopen(request,timeout=3)
                    self.assertEqual(denied.exception.code,400)
                    denied.exception.close()
            connector.assert_not_called()
        finally:
            server.shutdown();server.server_close();thread.join()

    def test_vegas_30_seconds_and_restore(self):
        fake=Mock()
        fake.__enter__=Mock(return_value=fake)
        fake.__exit__=Mock(return_value=False)
        originals={1:7,2:13,3:19}
        clock=Mock()
        clock.monotonic.side_effect=[0,0,29.9,30]
        with patch("bridge.snapshot_all",side_effect=[(0,originals),(0,originals)]),patch("bridge.time",clock):
            server,token=build_server("192.0.2.10",0,open_socket=Mock(return_value=fake))
            thread=threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            root=f"http://127.0.0.1:{server.server_port}"
            try:
                with urllib.request.urlopen(root,timeout=3) as page:
                    html=page.read().decode()
                    self.assertIn('<option selected>30</option>',html)
                    self.assertIn('id="select-all"',html)
                request=urllib.request.Request(root+"/api/vegas",
                    data=json.dumps({"channels":[1,2],"armed":True,"seconds":30}).encode(),
                    headers={"Content-Type":"application/json","X-OpenShow-Token":token})
                with urllib.request.urlopen(request,timeout=3) as reply:
                    self.assertEqual(json.load(reply)["states"],{"1":7,"2":13,"3":19})
                self.assertEqual(fake.sendall.call_count,3)
                self.assertEqual(fake.sendall.call_args_list[-1].args[0],fader(1,0,7)+fader(2,0,13))
                self.assertEqual(clock.monotonic.call_count,4)
            finally:
                server.shutdown();server.server_close();thread.join()
