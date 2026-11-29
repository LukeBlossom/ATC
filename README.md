# ATC

An original desktop air traffic control game. You work approach radar for the fictional Calder region, whose layout and runways in use change with each shift's seed: vector arrivals onto the ILS, climb departures out to their gates, and keep everyone 3 NM or 1,000 ft apart. Aircraft fly with real turn rates, climb and descent profiles and speed limits. Time runs at 1x by default and can be sped up to 16x; it drops back to 1x by itself when a conflict is predicted, a new aircraft calls or a call goes unanswered.

## Run it on macOS

Prerequisites, once:

1. Xcode command line tools: `xcode-select --install`
2. Rust: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
3. Node.js 20 or newer (for example `brew install node`)

Then, from the repository:

```sh
npm install
npm run tauri dev      # opens the game in a native window with hot reload
npm run tauri build    # builds ATC.app and a .dmg under src-tauri/target/release/bundle
```

`npm run dev` runs the same game in a browser at http://localhost:1420 if you just want to try it quickly.

## How to play

Select an aircraft (click it or its strip, or press Tab) and type instructions. You can also type the callsign first: `NWD12 L270 A40 S210`.

| Command | Meaning |
| --- | --- |
| `H270` | Fly heading 270, shortest turn |
| `L270` / `R090` | Turn left / right heading |
| `A40` | Climb or descend to 4,000 ft (hundreds of feet) |
| `S210` / `SR` | Speed 210 kt / resume normal speed |
| `DCT OKAPI` | Proceed direct to a fix |
| `HOLD FERNS` | Hold at a fix, right turns, one-minute legs |
| `ILS 27R` | Cleared ILS approach; intercept the final at 30° or less |
| `HO` | Hand off: arrivals once established, departures near their gate at 10,000 ft or above |

Everything can be done by clicking: select an aircraft, then click a waypoint (direct to it), a dot on the compass ring (fly that heading), a level on the altitude bar at the left, a speed on the speed bar at the right (SR resumes normal speed), or a runway or its final (cleared ILS). Dragging from a selected aircraft also points it. HO and the ILS buttons sit in the row above the radio log. Clicks only write the instruction into the command line, so you can combine several (for example a heading, then a level, then a speed) and check them; press Enter to transmit, Esc to clear. The Pause button (or Esc with nothing selected) opens a menu to resume, end the shift early and see the debrief, start a new shift, or quit. With the command line empty, Space pauses without the menu, `+` and `-` change speed, and `?` shows or hides the help panel over the radio log.

Approach height cues: each 5 NM tick on a final shows the glidepath altitude there in hundreds of feet. An aircraft cleared for an ILS shows its deviation in the data block (`ILS27R +4` means 400 ft above the glidepath; `GP` means on it).

Watch the readbacks: now and then a pilot reads back the wrong altitude and will fly it unless you correct them.

## Project layout

- `src/sim/` – the simulation: pure TypeScript, no DOM. Fixed 10 Hz step, seeded randomness, so a shift replays exactly from its seed and command log, at any speed.
- `src/ui/` – the Canvas 2D radar scope and settings.
- `src/main.ts` – wires the sim to the page: panels, input, the game loop.
- `src-tauri/` – the native macOS shell (Tauri 2).
- `tests/` – Vitest tests for the flight model, command parser, separation logic, determinism and a scripted full shift.

```sh
npm test           # run the tests
npm run typecheck  # TypeScript checks
```

## Status

First playable version. See the [feature proposal](https://claude.ai/artifact/9VqMTpyJbkgaZmK2rDJVKz) for what comes next: weather, emergencies, more regions, voice, a replay viewer.
