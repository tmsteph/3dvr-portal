import socket, threading, unittest
from roland import RolandConnection

class RolandReadTest(unittest.TestCase):
    def test_authenticated_read_only_commands(self):
        client,desk=socket.socketpair()
        self.addCleanup(client.close);self.addCleanup(desk.close)
        desk.settimeout(2);observed=[]
        def line():
            result=b""
            while not result.endswith(b"\n"):result+=desk.recv(1)
            return result
        def reply():
            desk.sendall(b"\xff\xfd\x03")
            observed.append(desk.recv(3))
            desk.sendall(b"Enter password:")
            observed.append(line())
            desk.sendall(b"Welcome to V-160HD.\n")
            for response in (b"\x02VER:V-160HD,3.02;",b"\x02DTH:002100,21;",b"\x02DTH:002101,20;"):
                observed.append(line());desk.sendall(response)
        worker=threading.Thread(target=reply);worker.start()
        try:
            conn=RolandConnection(client);conn.login("TEST")
            self.assertEqual(conn.read_state(),{"firmware":"3.02","program_raw":33,"preset_raw":32})
        finally:worker.join()
        self.assertEqual(observed,[b"\xff\xfb\x03",b"TEST\r\n",b"VER;\n",b"RQH:002100,000001;\n",b"RQH:002101,000001;\n"])
