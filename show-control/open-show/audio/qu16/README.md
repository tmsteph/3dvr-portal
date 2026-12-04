# OpenShow Qu-16 audio control

A Python 3 command-line tool for the main LR fader on inputs 1–16. It uses the Python standard library and the existing [OpenShow GPL license](../../LICENSE). The original hardware experiment used channel 11 on a Qu-16; this packaged version adds model identification, timeouts and a readback check.

From this directory, run the simulated tests on any laptop:

```sh
python3 -m unittest -v test_qu16
```

On the same wired LAN as a Qu-16, substitute its actual IP. This command only reads:

```sh
python3 qu16.py 192.168.1.60 11
```

To read all 16 inputs with one state request, use:

```sh
python3 qu16.py 192.168.1.60 --all
```

This mode cannot write and reports missing faders as unknown. It reports state request and parsing duration, not meter levels or motor travel.

On an unused rehearsal channel, explicitly request a write. **98 means 0 dB; 0 takes the fader to the bottom.** The example below sets channel 11 to unity.

```sh
python3 qu16.py 192.168.1.60 11 --set-raw 98
```

Each invocation opens a short-lived connection. A write prints before, target, actual and milliseconds from write through a fresh state snapshot. That timing includes state transfer and excludes motor travel. Continuous rides and EQ are future work.

[Contribute a soundcheck report or protocol fixture](https://github.com/tmsteph/3dvr-portal/issues/3991) · [Read the hardware field note](https://portal.3dvr.tech/blog/qu-16-midi-over-ethernet.html) · [Manufacturer protocol](https://www.allen-heath.com/content/uploads/2023/06/Qu_MIDI_Protocol_V1.9.pdf)
