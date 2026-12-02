"""OpenShow offline rehearsal cue runner. No device connections or hardware writes."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from enum import Enum
import json
import time
from typing import Callable, Protocol


class Surface(str, Enum):
    AUDIO = "qu"
    VIDEO = "roland"
    GRAPHICS = "windows"
    LIGHTING = "stage-cl"


class Action(str, Enum):
    LEVEL = "level"
    MUTE = "mute"
    SOURCE = "source"
    GRAPHIC = "graphic"
    MANUAL = "manual-action"


@dataclass(frozen=True)
class Cue:
    at_ms: int
    surface: Surface
    action: Action
    target: str
    value: int | bool | str


class Adapter(Protocol):
    """Abstract state contract for a future separately validated device adapter."""
    def snapshot(self) -> dict[str, int | bool | str]: ...
    def apply(self, cue: Cue) -> None: ...
    def restore(self, state: dict[str, int | bool | str]) -> None: ...


class SimulatedAdapter:
    """An in-memory model, deliberately without network or hardware access."""
    def __init__(self) -> None:
        self.state: dict[str, int | bool | str] = {}

    def snapshot(self) -> dict[str, int | bool | str]:
        return self.state.copy()

    def apply(self, cue: Cue) -> None:
        self.state[f"{cue.action.value}:{cue.target}"] = cue.value

    def restore(self, state: dict[str, int | bool | str]) -> None:
        self.state = state.copy()


def cue(at_ms: int, surface: Surface, action: Action, target: str,
        value: int | bool | str) -> Cue:
    return Cue(at_ms, surface, action, target, value)


def show_open() -> tuple[Cue, ...]:
    # Role names are not physical channels. Relative level values are conceptual.
    return (
        cue(0, Surface.GRAPHICS, Action.GRAPHIC, "slide", "OPENSHOW / WALK-IN"),
        cue(0, Surface.VIDEO, Action.SOURCE, "program", "graphics"),
        cue(0, Surface.AUDIO, Action.LEVEL, "house", 40),
        cue(0, Surface.AUDIO, Action.MUTE, "mic", True),
        cue(1000, Surface.LIGHTING, Action.MANUAL, "autopilot", "Operator starts chase locally"),
        cue(2000, Surface.AUDIO, Action.LEVEL, "house", 30),
        cue(3000, Surface.AUDIO, Action.LEVEL, "house", 20),
        cue(4000, Surface.AUDIO, Action.LEVEL, "house", 10),
        cue(5000, Surface.AUDIO, Action.LEVEL, "house", 0),
        cue(5000, Surface.GRAPHICS, Action.GRAPHIC, "slide", "OPENSHOW / WELCOME"),
        cue(6000, Surface.AUDIO, Action.LEVEL, "mic", 25),
        cue(6000, Surface.AUDIO, Action.MUTE, "mic", False),
    )


def beat_sync() -> tuple[Cue, ...]:
    # 120 BPM virtual metronome. No listening, audio beat detection or lighting feedback.
    cues = [cue(0, Surface.LIGHTING, Action.MANUAL, "autopilot",
                "Operator starts local Autopilot at 120 BPM")]
    for step in range(16):
        color = "CYAN" if step % 2 == 0 else "GOLD"
        cues.append(cue(step * 500, Surface.GRAPHICS, Action.GRAPHIC, "slide", f"OPENSHOW / {color}"))
        cues.append(cue(step * 500, Surface.VIDEO, Action.SOURCE, "program",
                        "virtual-graphics-a" if step % 2 == 0 else "virtual-graphics-b"))
    return tuple(cues)


def breakout() -> tuple[Cue, ...]:
    return (
        cue(0, Surface.GRAPHICS, Action.GRAPHIC, "slide", "OPENSHOW / BREAKOUT"),
        cue(0, Surface.VIDEO, Action.SOURCE, "program", "graphics"),
        cue(0, Surface.AUDIO, Action.LEVEL, "mic", 25),
        cue(0, Surface.AUDIO, Action.MUTE, "mic", False),
        cue(3000, Surface.GRAPHICS, Action.GRAPHIC, "slide", "1 / THE PLAN"),
        cue(3000, Surface.VIDEO, Action.SOURCE, "program", "graphics"),
        cue(6000, Surface.GRAPHICS, Action.GRAPHIC, "slide", "2 / THE DEMO"),
        cue(6000, Surface.VIDEO, Action.SOURCE, "program", "graphics"),
        cue(9000, Surface.GRAPHICS, Action.GRAPHIC, "slide", "3 / QUESTIONS"),
        cue(9000, Surface.VIDEO, Action.SOURCE, "program", "graphics"),
        cue(12000, Surface.AUDIO, Action.MUTE, "mic", True),
        cue(12000, Surface.AUDIO, Action.LEVEL, "mic", 0),
        cue(12000, Surface.GRAPHICS, Action.GRAPHIC, "slide", "OPENSHOW / THANK YOU"),
    )


SHOWS = {"show-open": show_open, "beat-sync": beat_sync, "breakout": breakout}


def run_simulation(
    cues: tuple[Cue, ...],
    adapters: dict[Surface, SimulatedAdapter],
    emit: Callable[[dict], None],
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    hold_ms: int = 1000,
) -> None:
    """Schedule against one monotonic origin, preserving order for equal-time cues.

    Only simulated adapters are accepted. Manual lighting actions are explicitly
    logged, not executed or simulated as successful physical commands.
    """
    if not cues or any(type(c.at_ms) is not int or c.at_ms < 0 for c in cues):
        raise ValueError("A non-empty timeline of nonnegative millisecond cues is required")
    if any(a.at_ms > b.at_ms for a, b in zip(cues, cues[1:])):
        raise ValueError("Timeline must be sorted")
    if type(hold_ms) is not int or hold_ms < 0:
        raise ValueError("Hold must be a nonnegative integer")
    if any(type(a) is not SimulatedAdapter for a in adapters.values()):
        raise ValueError("Offline simulations accept only in-memory adapters")
    if any(c.surface not in adapters for c in cues if c.action != Action.MANUAL):
        raise ValueError("Missing simulation surface")
    states = {surface: adapter.snapshot() for surface, adapter in adapters.items()}
    origin = clock()

    def wait_until(at_ms: int) -> None:
        remaining = origin + at_ms / 1000 - clock()
        if remaining > 0:
            sleep(remaining)

    try:
        for c in cues:
            wait_until(c.at_ms)
            elapsed = round((clock() - origin) * 1000, 3)
            manual = c.action == Action.MANUAL
            if not manual:
                adapters[c.surface].apply(c)
            emit({"mode": "simulation", "status": "manual-required" if manual else "simulated",
                  "scheduled_ms": c.at_ms, "elapsed_ms": elapsed,
                  "surface": c.surface.value, "action": c.action.value,
                  "target": c.target, "value": c.value})
        wait_until(cues[-1].at_ms + hold_ms)
    finally:
        for surface, state in states.items():
            adapters[surface].restore(state)
        emit({"mode": "simulation", "status": "model-restored",
              "physical_device_writes": 0})


class VirtualClock:
    def __init__(self) -> None:
        self.now = 0.0

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("show", choices=SHOWS)
    parser.add_argument("--instant", action="store_true",
                        help="Use a virtual clock, without waiting for physical time")
    args = parser.parse_args(argv)
    adapters = {surface: SimulatedAdapter() for surface in Surface}
    clock = VirtualClock() if args.instant else None
    print(json.dumps({"mode": "simulation", "show": args.show,
                      "clock": "virtual" if clock else "monotonic",
                      "notice": "No physical device connections or writes; not a filmed or verified hardware test."}))
    run_simulation(SHOWS[args.show](), adapters, lambda event: print(json.dumps(event), flush=True),
                   clock.monotonic if clock else time.monotonic,
                   clock.sleep if clock else time.sleep)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
