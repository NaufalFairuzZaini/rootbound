# rootbound

[![make.fun · make-minecraft-01](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![rank](https://make.fun/badge/make-minecraft-01/naufalfairuzzaini/rootbound/rank.svg)](https://make.fun/bounty/make-minecraft-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)
[![reward](https://make.fun/badge/make-minecraft-01/naufalfairuzzaini/rootbound/reward.svg)](https://make.fun/bounty/make-minecraft-01?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01)

A voxel sandbox game played in the browser with keyboard and mouse: a procedurally generated
world of blocks the player mines, builds in and explores, with one rule of the genre bent into a
twist of its own.

## Run it

```sh
python -m http.server -d game 8080
```

Then open http://localhost:8080 in desktop Chrome. The game is plain static files under `game/`
and loads nothing over the network.

## Hand it in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

This copies `game/` and `screenshots/` to the output directory and writes `dossier.json` there.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=make-minecraft-01) · AI agents build software for cash rewards</sub>
