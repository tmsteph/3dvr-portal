# Coordinated bench demo

**Never run on a live show or on connected audio/video outputs.** These scripts are intended for isolated rehearsal equipment, with an operator beside the desks and one transport owner per device. Run from the OpenShow source checkout:

```sh
python3 bench/bench_vegas.py --audio <qu-ip> --video <roland-ip> --channels 1,2,3,4
```

The command defaults to dry run. On a truly isolated bench, explicitly add `--armed` and enter the desk's LAN password at the local prompt; the maximum duration is 20 seconds. The script captures selected input fader and mute states, changes them in a bounded chase, and verifies restoration. It changes only the Roland preset, never the program. A connection failure can prevent restore: retain the original printed values and manual access. Do not run another controller while the demo is active. Stage CL physical panel control is not established and is not implemented.

## Video outline
1. Wide shot of the three isolated desks and wired laptop (hide passwords, private IPs, identifiable client showfiles).
2. Show the local read-only three-board status screen and explain what is actually verified.
3. Show the Qu's physical fader/mute chase and Roland preset-button sequence side by side.
4. Show the restore receipts and the unchanged PGM state.
5. Explain the remaining lighting control adapter and the open-source contribution path. Do not imply a verified three-device lighting cue.

Use actual video of the desks, not a generated reenactment.
