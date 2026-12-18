# Malleable, Destructive Interfaces

**Thomas Stephens, 3DVR — 2026-11-29**

*This paper records Thomas's design direction for the Portal, in his words and from his examples. It is a direction, not a spec. Specs come later, per surface.*

> "The keyboard should turn into a ball when I want. We need better interfaces."
>
> "Something malleable, destructive."

## The problem: fixed chrome

Every interface we use is built out of fixed chrome. Keyboards, toolbars, panels, windows: they take up the same amount of space whether you are using them or not. A keyboard covers half your phone screen while you are reading what you typed. A toolbar sits there all day for the two buttons you press twice a week.

And getting rid of them is bureaucratic. You hunt through menus. You find a settings page. You click a little X that lives in one exact spot, the spot the designer chose, not the spot your hand is.

The interface decides how big it is. The interface decides when it leaves. The person using it just works around it. That is backwards.

## Principle 1: A control takes the shape of its job

A control should be exactly as big as the thought you are having with it, and no bigger.

The example that started this: the keyboard. While you are typing, it is a full keyboard, every key where your fingers expect it. The moment you are done, it should collapse into a small ball. You can flick the ball into a corner. You can grab it and put it where you want it. You can squeeze it and it opens back up.

This is not show and hide. Show and hide is two fixed states with a settings page in between. Morphing is continuous. Size follows intent, the way a hand opens and closes. A panel you are reading is wide. A panel you are glancing at is a strip. A panel you are done with is a dot, and the dot is still there, in your space, where you left it.

## Principle 2: Malleable

Malleable means you reshape the thing itself, with your hands.

Not layout settings. Not a preferences panel with three density options somebody picked for you. You grab the edge of a window and stretch it. You fold a panel in half. You tear two stuck-together tools apart and stick them somewhere else. The interface is material, like clay or paper, and your hands are the tools.

When you reshape something, the system remembers your shape. Your workspace should look like your desk: arranged by you, a little messy in the ways that make sense to you, not reset to factory order every time you open it.

## Principle 3: Destructive

Destruction is a first-class interaction, and it should feel good.

Paper has this right. You finish with a note, you crumple it, you throw it away. Nobody asks "Are you sure?" Nobody makes you drag it to a special trash folder and then empty the folder on Thursdays. You crush it, it's gone, and your desk is clear. That little physical act of throwing something away is part of thinking.

Interfaces should work the same way. Done with a draft? Crush it. Done with a window? Tear it off and toss it. Discarding work should be as easy and as physical as discarding paper, because half of working is deciding what not to keep.

Here is the part that makes it safe: undo does not come from the interface refusing to let go. It comes from the system remembering. This is the same idea as Branches in the Portal: every message is a fork point, unchosen branches persist, and you can re-enter one when the facts change. Destruction applies to the surface, to what is in front of you. What you chose to keep, the system keeps. Permanence is a choice you make, never a default trap the interface sets for you. You should never need a confirmation dialog because the design was too scared to remember anything.

So the rule is simple: your hands can destroy anything on the surface, instantly, with no ceremony. Recovery lives underneath, in history and branches, where it belongs.

## What this means for the Portal

The Portal is an operating system, so this is not decoration. It is how the thing should work at the lowest level.

First candidates:

- **Input on touch devices.** The on-screen keyboard and dictation surface are the canonical case. Full size while typing, a grabbable ball when not.
- **The launcher.** Apps you live in stay big. Apps you have not touched shrink to markers at the edge of your space, where you left them.
- **Windows and panels.** Reshape by hand, fold away by hand, tear off and discard by hand. Shapes persist per app, per person.
- **The Operator surface.** An agent's working surface should swell while it is doing something you need to watch and collapse to a ball you can check on, instead of another window competing for the screen.

## Open questions

- **Discoverability.** If a control can be any shape, how does someone new learn what it can do? The ball has to invite a squeeze without a tutorial.
- **Accessibility.** Gestures cannot be the only way. Every crush, tear, and morph needs an equivalent that works with a switch, a keyboard, a screen reader, or tired hands.
- **Safety.** No destructive gesture should ever land on the only copy of something that matters. Destructive applies to surfaces and drafts. The system's memory underneath is what the user said to keep.
- **Performance.** Continuous morphing has to stay smooth on cheap hardware and phones. A morph that stutters teaches people to hate morphing.

## Non-goals

- No physics for its own sake. If the ball does not make the interface smaller in your life, it is a toy, not a principle.
- No taking away the boring way. Buttons and menus stay available. Malleable is an addition, not a replacement, until it has earned the job.
- No fake destruction. If crushing something does not actually clear it from the user's space and mind, we did not ship the principle, we shipped an animation.

## The short version

Interfaces should take up exactly as much room as the thought you are having. You shape them with your hands. When you are done, you crush them and throw them away, and the system remembers what you chose to keep. Nothing precious. Nothing permanent unless you say so.
