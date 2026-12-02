# Three OpenShow offline rehearsal recipes

These recipes provide a cue list and timestamped event logs for three planned demo takes. **They do not connect to a board or computer, play sound, detect beats, produce footage, or control physical equipment.** They restore the starting model state, not a real console.

Run using Python 3.10+ (standard library only), from this directory:

```sh
python3 rehearsal_cues.py show-open --instant
python3 rehearsal_cues.py beat-sync --instant
python3 rehearsal_cues.py breakout --instant
python3 -m unittest test_rehearsal_cues
```

Without `--instant`, the same timeline uses a real monotonic clock; omit it to rehearse cue timing. Each output line is JSON, suitable for collecting a time-stamped test log. `manual-required` means a human cue, not a successful remote device command.

| Recipe | Planned action | What would be needed for an actual filmed test |
| --- | --- | --- |
| Show open | Original walk-in title; lighting operator starts Autopilot; fade house role down; show welcome graphic and unmute mic role | Confirm actual Qu channel/levels and Roland input for verified show PC graphics, route audio safely, patch lighting and start Stage CL locally |
| Beat sync | Alternate original CYAN/GOLD text and virtual video sources every 500 ms at 120 BPM | Establish a shared verified timing or beat signal; local Stage CL Autopilot is not remotely driven; map valid graphics inputs |
| Breakout | Original title, plan, demo, questions and thank-you graphics; simulated video source and mic role follow | Validate Windows slide advance/graphics adapter and video/audio mapping |

All audio role names and numbers are **conceptual simulation values**, not physical channel assignments, dB or MIDI instructions. Before integrating hardware, validate every adapter with readback, explicit rehearsal arming, manual ownership/stop and recovery checks; keep the network control private. Do not treat the simulated logs as physical verification. For actual article footage, use original graphics and record the isolated bench with the operator's consent.

The `Cue`, `Surface`, `Action` and abstract `Adapter` types define a future integration boundary; this CLI accepts only its own in-memory adapters. No physical adapter is included or imported.
