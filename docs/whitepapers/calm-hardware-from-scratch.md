# Calm Hardware, From Scratch

**Thomas Stephens, 3DVR — 2026-11-29**

*This paper records Thomas's direction for the physical side of 3DVR: what our things should be made of, how typing should feel, and how the work gets built. It is a direction, not a spec. Specs live in the issues linked from the repo.*

> "E-ink, wood, metal, that's it."
>
> "Make it all from scratch, community based and open source. I'm member 0."

## The palette

Five materials. E-ink for the screen. Wood and metal for the body. Linen and cork for the soft layer: grip, lining, pinboard, quiet texture. No glowing plastic.

This is not a style preference. It is a filter. Every physical thing we make gets judged against those five, and anything that needs a sixth has to argue for its life.

The reasons are practical. These materials age instead of obsolescing: wood and metal wear in, linen softens, cork forgives. They can be repaired by the person who owns them. None of them glow at you in the dark. The Portal runs as background infrastructure. Its hardware should behave the same way: present, useful, and quiet.

## E-ink: the screen that behaves like paper

E-ink is the only display material that fits the palette, because it is the only one that behaves like paper instead of like a television. It is bistable: it holds an image with no power at all and spends energy only when the image changes. It is reflective, so it gets easier to read as the sun gets brighter, exactly backwards from every glowing screen. A reader built on it measures battery in weeks. A sign built on it can run a season on a coin cell.

The honest limits, because we do not sell fantasies:

- **Refresh is slow.** Full refreshes take seconds on small panels, and color is slower. Fast monochrome monitor modes exist but trade image quality for speed. E-ink is for things that change occasionally, not video.
- **Color is muted.** Kaleido and Spectra panels do real color, but it is print color, not screen color. That is fine for us. Print is the aesthetic.
- **It costs more, and supply is narrow.** Big panels are genuinely expensive, and most panels trace back to one maker. Small prototyping panels, though, are cheap.

What is buyable right now, checked today: Dasung's Paperlike line and BOOX's Mira line sell e-ink monitors at 13.3 and 25.3 inches, several hundred dollars for the small ones, well over a thousand for the big ones. Waveshare sells e-paper panels and Raspberry Pi driver boards from under two inches to over thirteen, the small ones for tens of dollars. Electronic shelf labels, built on E Ink's Spectra panels, already run for years on a battery in every grocery store in America. And the Modos Paper Monitor dev kit is an open-hardware e-ink monitor, FPGA driver board and all, under the CERN Open Hardware License. The from-scratch route is already proven.

## Typing without the keyboard: smash input

> "I don't really want keyboard anymore. I think the near term solution might be chorded. Can we do like what would be swipe on phone but we just smash fingers on the qwerty?"
>
> "I just can't keep typing like this."

The ancestor is stenography. Court reporters press many keys at once, one chord per syllable, and keep up with speech. The Open Steno Project's Plover already does this on an ordinary QWERTY keyboard, free and open source. Its one hardware demand is honest: true simultaneous chords need n-key rollover, and Plover ships workarounds, arpeggiation and rolling, for boards without it.

The new idea is the swipe part. Swipe typing works because a sloppy path across the glass is still a unique signature for the word. A finger smash is the same thing in chord form: which keys went down, in what order, with what timing is a signature too. Software can decode the word you meant from the burst you actually made. Sloppy is not the failure mode. Sloppy is the input.

The layout bargain matters as much as the decoding. QWERTY letters stay where they are, for spelling, for shortcuts, for every habit your hands already own. Chords ride on top, for whole common words. Nothing to unlearn before it pays you back.

And the near-term deliverable is software, not hardware: a chorded program that runs as a Chrome extension or a Linux-first multiplatform app, capturing bursts on the keyboard you already own. This is step one, ahead of every hardware idea in this paper, because the hands are hurting now and software ships first.

## Keycaps that tell the truth

> "I always thought dvorak would be cool but we need something closer to qwerty and led key caps or something."
>
> "Maybe e-ink."

Alternative layouts die on switching cost: weeks of being slow before you are fast. The bridge is a combo board with both legends printed. One keycap, QWERTY and Dvorak side by side. You type QWERTY today, flip the layout in software the day you feel like it, and the board has been quietly teaching you the whole time. Training wheels you can read.

The later form of the same idea is keycaps that relabel themselves. E-ink beats LED for this, and it is not close: a legend changes rarely, so e-ink's slow refresh never matters, it spends power only on the change, and it reads in sunlight like print instead of glowing like a gaming rig. The keyboard reshapes its own labels for chords, for layouts, for whoever sits down at it. That is the malleable-interfaces paper, in hardware.

![Concept sketch of the keyboard: e-ink keycaps on a wood and metal board, linen wrist rest](assets/calm-hardware-keyboard.webp)

*The board: e-ink keycaps that relabel themselves, wood, metal, linen. Nothing glows.*

The graveyard deserves one honest paragraph. Sonder announced an e-ink keyboard in 2015 and never shipped it. Nemeio crowdfunded one, spent years in delays, only recently reached production, and released its full source code as open source in 2025. The lesson is not that relabeling keys is impossible. It is that eighty tiny displays are a manufacturing wall, and you do not start there. Start with printed dual legends and software; let the e-ink board be the research track it honestly is.

## Where e-ink fits this life

- **The study booklet.** The Rosicrucian study system already has its shape: a booklet of lessons, DCIC-style. E-ink is that booklet, battery in weeks, no glow at night.
- **The farm and the preserves.** Off-grid is where e-ink laps everything. Gate boards, garden markers, signage that update once a day and run all season on solar and a coin cell.
- **Events.** Thomas's day job runs on room signs and name badges. An e-ink badge or breakout-room board updates from a spreadsheet and never needs a power drop run to it.
- **The calm dashboard.** The Portal day view on a wall panel that refreshes every few minutes and spends almost nothing to exist. The operating system, on paper.

![Concept sketch of the study booklet: e-ink lessons in a linen cover, on a wooden table](assets/calm-hardware-booklet.webp)

*The study booklet: lessons on e-ink, bound in linen.*

![Concept sketch of the calm dashboard: the Portal day view on an e-ink panel in a wood frame](assets/calm-hardware-dashboard.webp)

*The calm dashboard: the Portal day view on paper, in a wood frame.*

## From scratch, community, open source

> "Github issues, schedules, releases, keep it all open."

From scratch means we build the layers we can honestly build: the boards, the firmware, the enclosures, the software. A bought e-ink panel is a material, like the wood. Nobody mills their own microchips, and pretending otherwise is theater. What we refuse is the black box: if we cannot open it, document it, and teach a member to rebuild it, it does not go in.

Community based means members build, not just buy. Open source means the designs, the code, and the process are public by default. The operating rule is Thomas's: planning, schedules, and releases live in public GitHub issues. No private roadmap the community hears about later.

## Member 0

Member 0 is the founder seat: the member who exists before there is anyone to be a member with. The seat is not a throne. It is the one that sets the norms by going first: build it from scratch, keep it open, use the five materials, write it down where everyone can see. Everyone after member 0 gets the same deal: the plans in the open, the files in the open, and hardware that respects their attention.

## Open questions

- **The chord dictionary.** Adopt Plover's theory and dictionary wholesale, or design a smaller, friendlier chord set for the few hundred commonest words first? Our instinct: small set first, Plover compatibility as the growth path.
- **Real keyboards.** How many boards people already own report enough simultaneous keys for bursts? The spike has to measure this, with arpeggiation as the fallback, not assume it.
- **Partial relabeling.** If eighty e-ink caps are the wall, is the sane middle a board where only the chord keys relabel? Unknown until the feasibility pass prices it.
- **Panel sourcing.** Which panels can a small community project buy in small quantities, year after year? Waveshare-class modules are the current answer; the prototype verifies it.

## The short version

E-ink, wood, metal, linen, cork. Typing by chord and smash, decoded by software, on the keyboard you already own, first. Keyboards whose caps tell the truth, printed now and e-ink later. Everything from scratch where it counts, built by the community, planned and released in the open. Member 0 goes first.
