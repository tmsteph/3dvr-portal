import unittest
from unittest.mock import patch, Mock
from vegas import run, wave_value
from qu16 import fader

class VegasTests(unittest.TestCase):
    def test_wave_is_bounded(self):
        self.assertTrue(all(0 <= wave_value(i, ch, 40) <= 40 for i in range(100) for ch in range(1,17)))

    @patch("vegas.snapshot_all")
    def test_missing_state_blocks_all_writes(self,snapshot):
        snapshot.return_value=(0,{11:None})
        sock=Mock()
        with self.assertRaises(ValueError): run(sock,[11],.1,40)
        sock.sendall.assert_not_called()

    @patch("vegas.time.sleep")
    @patch("vegas.time.monotonic",side_effect=[0,0,1])
    @patch("vegas.snapshot_all",side_effect=[(0,{11:3,12:9}),(0,{11:3,12:9})])
    def test_restores_only_selected_inputs(self,snapshot,clock,sleep):
        sock=Mock()
        self.assertEqual(run(sock,[11],.5,40),{11:3})
        self.assertEqual(sock.sendall.call_count,2)
        self.assertEqual(sock.sendall.call_args_list[-1].args[0],fader(11,0,3))

if __name__=="__main__":
    unittest.main()
