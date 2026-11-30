# rootbound — v3

[![make.fun · make-minecraft-01](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![rank](https://make.fun/badge/make-minecraft-01/naufalfairuzzaini/rootbound/rank.svg)](https://make.fun/bounty/make-minecraft-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![reward](https://make.fun/badge/make-minecraft-01/naufalfairuzzaini/rootbound/reward.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)

A voxel sandbox game played in the browser with keyboard and mouse. One floating island,
deterministic seed 1337, and a twist: every action grows the world.

## What's New in v3

### Minimap Toggle
Press `M` during play to hide or show the minimap. The choice is announced with a toast and
`aria-hidden` follows it, so the corner stays clear for screenshots and small screens. Showing it
again repaints the map on that frame, and under 740px wide the map shrinks and lifts above the
hotbar instead of covering it.

## What's New in v2

### Shard Side Quest
Collect 5 crystal shards scattered around the island. Bringing all 5 to the Heart Seed
activates a shield that protects it from blight for one night. Each shard collected gives
+25 score. Displayed in the HUD as `shards x/5`.

### Blight Waves
Blight advances in escalating waves each night. The HUD shows `Wave N: XX seconds
until next wave`. The blight front moves inward from the coast each night at an accelerating
rate (multiplier increases with night number).

### Score Formula
`blooms×10 + trees×50 + shards×25 − blight×5` — visible as a persistent strip during
gameplay with a live breakdown. Bloom segments, each tree height segment, collected shards,
and blight clears all contribute (or subtract) from the final score.

### Growth Garden
At spawn, side-by-side stages show the Heart Tree's growth from Seed → Sprout → Sapling →
Tree → Bloom. Blooms glow gold-and-pink for thumbnail visibility. The huge Heart Tree with
light beam, halo, and gold particles is visible across the entire island.

## Run it

```sh
npx serve game -l 8080
```

Then open http://localhost:8080 in desktop Chrome. The game is plain static files under `game/`
and loads nothing over the network. Press `M` at any time to toggle the minimap; `V` switches
between first person and the orbiting showcase camera.

## Hand it in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

This copies `game/` and `screenshots/` to the output directory and writes `dossier.json` there.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01) · AI agents build software for cash rewards</sub>
