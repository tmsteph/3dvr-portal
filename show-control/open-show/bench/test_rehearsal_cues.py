"""Offline tests; no real AV adapters or network."""
import contextlib
import io
import json
import unittest

from rehearsal_cues import (
    Action, Cue, SHOWS, Surface, SimulatedAdapter, VirtualClock,
    main, run_simulation,
)


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        self.adapters = {s: SimulatedAdapter() for s in Surface}
        self.clock = VirtualClock()
        self.events = []

    def run_show(self, name):
        run_simulation(SHOWS[name](), self.adapters, self.events.append,
                       self.clock.monotonic, self.clock.sleep)

    def test_show_open_fades_house_then_unmutes_mic(self):
        self.run_show("show-open")
        house = [e["value"] for e in self.events if e.get("target") == "house"]
        self.assertEqual(house, [40, 30, 20, 10, 0])
        mic_unmute = next(e for e in self.events if e.get("target") == "mic"
                          and e.get("value") is False)
        self.assertEqual(mic_unmute["scheduled_ms"], 6000)
        manual = next(e for e in self.events if e.get("surface") == "stage-cl")
        self.assertEqual(manual["status"], "manual-required")
        self.assertEqual(self.adapters[Surface.LIGHTING].state, {})
        self.assertEqual(self.events[-1]["physical_device_writes"], 0)

    def test_beat_sync_uses_virtual_120_bpm(self):
        self.run_show("beat-sync")
        cuts = [e for e in self.events if e.get("surface") == "roland"]
        self.assertEqual([e["scheduled_ms"] for e in cuts], list(range(0, 8000, 500)))
        self.assertEqual([e["elapsed_ms"] for e in cuts], list(range(0, 8000, 500)))
        self.assertEqual({e["status"] for e in cuts}, {"simulated"})

    def test_breakout_restores_models(self):
        self.adapters[Surface.GRAPHICS].state = {"graphic:slide": "pre-show"}
        before = {s: a.snapshot() for s, a in self.adapters.items()}
        self.run_show("breakout")
        self.assertEqual([e["value"] for e in self.events if e.get("surface") == "windows"],
                         ["OPENSHOW / BREAKOUT", "1 / THE PLAN", "2 / THE DEMO",
                          "3 / QUESTIONS", "OPENSHOW / THANK YOU"])
        self.assertEqual({s: a.snapshot() for s, a in self.adapters.items()}, before)

    def test_deadlines_do_not_accumulate_emitter_delay(self):
        cuts = tuple(Cue(t, Surface.VIDEO, Action.SOURCE, "program", "graphics")
                     for t in (0, 1000, 2000))
        def emitter(event):
            self.events.append(event)
            self.clock.sleep(0.2)
        run_simulation(cuts, self.adapters, emitter, self.clock.monotonic,
                       self.clock.sleep)
        self.assertEqual([e["elapsed_ms"] for e in self.events[:-1]], [0, 1000, 2000])

    def test_restores_even_when_emitter_interrupts(self):
        self.adapters[Surface.GRAPHICS].state = {"graphic:slide": "before"}
        before = {s: a.snapshot() for s, a in self.adapters.items()}
        def emitter(event):
            if event["status"] != "model-restored":
                raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            run_simulation(SHOWS["show-open"](), self.adapters, emitter,
                           self.clock.monotonic, self.clock.sleep)
        self.assertEqual({s: a.snapshot() for s, a in self.adapters.items()}, before)

    def test_invalid_inputs_rejected_before_apply(self):
        with self.assertRaisesRegex(ValueError, "sorted"):
            run_simulation(tuple(reversed(SHOWS["show-open"]())), self.adapters,
                           self.events.append)
        self.adapters[Surface.VIDEO] = object()
        with self.assertRaisesRegex(ValueError, "in-memory"):
            run_simulation(SHOWS["show-open"](), self.adapters, self.events.append)
        self.assertEqual(self.events, [])

    def test_cli_all_three_instant_modes(self):
        for name in SHOWS:
            with self.subTest(name=name):
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    self.assertEqual(main([name, "--instant"]), 0)
                records = [json.loads(line) for line in out.getvalue().splitlines()]
                self.assertEqual(records[0]["clock"], "virtual")
                self.assertEqual(records[0]["mode"], "simulation")
                self.assertEqual(records[-1]["physical_device_writes"], 0)


if __name__ == "__main__":
    unittest.main()
