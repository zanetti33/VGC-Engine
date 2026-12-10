# VGC Engine

Finds the best plays in a Pokémon VGC (doubles) battle.

You give it:
- **your team** with full details (Showdown export or a spreadsheet saved as CSV: EVs, IVs, nature, item, ability, Tera type, moves), and
- **the opponent's open team sheet** (species, ability, item, moves, Tera type, nature; no EVs),
- plus the **current board** (who is on the field, HP %, status, boosts, Tailwind / Trick Room / weather / terrain).

It then recommends what your two active Pokémon should do this turn.

## Formats

- **Scarlet/Violet style** (EVs 0-252, 510 total, IVs, Tera with `--tera`).
- **Pokémon Champions style** (Stat Points: 0-32 per stat, 66 total, IVs always 31, Mega Evolution).
  Stat Points are detected automatically when every value on the `EVs:` line is at most 32 and they total at most 66,
  or you can write `SPs: 32 HP / 2 Atk / 32 SpD`, use `SP` spreadsheet columns (`HP SP`, `SpA SP`), or force it with `--stats sp`.
  At level 50 each Stat Point adds exactly +1 to the stat, so the engine feeds the damage calc the equivalent EVs (4 for the first point, 8 for each one after).
  Hidden opponent spreads are then guessed in Stat Points as well (for example 32 SpA / 32 Spe / 2 HP).
- **Mega Evolution** is considered automatically for any Pokémon holding its Mega Stone (once per side per battle; `--no-mega` turns it off).
  The new forme's ability (Drought, Thick Fat, ...) and stats apply from that turn, including turn order.

```bash
npm run cli -- -t examples/champions-team.txt -o examples/champions-opp-sheet.txt \
  --leads "Charizard,Venusaur" --opp-leads "Incineroar,Gengar"   # Reg M-D rules applied automatically
```

## How it works

1. **Parsing** (`src/parse`): Showdown paste or CSV into team members, validated against game data from `@pkmn/dex` (typos are reported).
2. **Opponent spread inference** (`src/infer`): the open sheet hides EVs, so each opponent Pokémon gets several weighted candidate spreads (max offense, bulky offense, balanced; Trick Room or support variants) guessed from its nature and moves.
3. **Damage** (`src/calc`): every attack goes through Smogon's [`@smogon/calc`](https://github.com/smogon/damage-calc) in doubles mode (spread modifier, Ruin abilities, Booster Energy, screens, weather, terrain, Helping Hand).
4. **Turn resolution** (`src/battle`): priority (Prankster, Grassy Glide, Gale Wings, Triage), Speed recalculated after every action as in Gen 8+ (Tailwind, Trick Room, Scarf, weather abilities, paralysis, Booster Energy), Protect variants, Wide Guard / Quick Guard, Follow Me / Rage Powder, Fake Out, flinch, Sucker Punch, Taunt, Prankster vs Dark, Good as Gold, terrain effects, Intimidate and weather/terrain on switch-in (5 turns, 8 with rocks), weather-dependent accuracy, two-turn moves, pivot moves with a chosen switch-in, Choice lock, Assault Vest, Focus Sash / Sturdy, Sitrus Berry, Life Orb, Rocky Helmet, Knock Off, Regenerator, Commander (Tatsugiri + Dondozo), Unburden and terrain seeds, contact and on-hit abilities (Spicy Spray, Weak Armor, Water Compaction, Emergency Exit, ...), stat changes with Defiant / Competitive, status (sleep lasts 1-3 turns), residual damage. Damage is applied in expectation (mean roll × hit chance) and each Pokémon carries a probability of still standing. Speed ties go to the opponent, so recommendations stay on the safe side.
5. **Search** (`src/search`): both players choose simultaneously, so the engine builds a payoff matrix of my joint actions × the opponent's joint actions, averaged across the opponent spread scenarios, and solves it for a Nash equilibrium (regret matching). It reports the equilibrium mix, the expected value of each play, and the safest (maximin) play.
6. **Look-ahead** (`src/search/lookahead.ts`, `--depth N`): each future turn is another matrix game, solved the same way, and its equilibrium value becomes the payoff of the turn before. To keep the tree small, the root keeps the best `--root-width` plays per side from the one-turn game, and deeper turns keep `--width` candidates per side, picked by how they score against the opponent's greedy play and a passive opponent. Depth 2 takes about 1.5 seconds, depth 3 about 15 seconds on the example board. Deeper turns use the most likely opponent spread only (the one-turn matrix still hedges across all of them); `--hedge-deep` searches every spread at about 3x the cost.
7. **Evaluation** (`src/eval`): HP and Pokémon remaining, boosts, status, Tailwind / Trick Room turns, Tera still available.

See [ROADMAP.md](ROADMAP.md) for what is planned next (deeper search, redirection, usage-stat spreads, team preview).

## Usage

```bash
npm install
npm test

# Quick: name the leads
npm run cli -- --team examples/my-team.txt --opp examples/opp-sheet.txt \
  --leads "Incineroar,Flutter Mane" --opp-leads "Tornadus,Chi-Yu" --switches --tera

# Full board description
npm run cli -- -t examples/my-team.txt -o examples/opp-sheet.txt -s examples/turn1.json --calcs

# Look two turns ahead
npm run cli -- -t examples/my-team.txt -o examples/opp-sheet.txt -s examples/turn1.json --depth 2
```

Example output:

```
Turn 1: Incineroar + Flutter Mane  vs  Tornadus + Chi-Yu
Speed (opponent = inferred): Incineroar 82, Flutter Mane 307, Tornadus 179, Chi-Yu 152
Opponent spread scenarios: max offense 45%, bulky offense 35%, balanced 20%
Searched 48 x 30 joint actions. Position value: 0.26

Recommended plays (mixed strategy, % = how often to pick it):
   57%  ev +0.26  worst 0.24  | Incineroar: Fake Out → Chi-Yu  &  Flutter Mane: Dazzling Gleam
   43%  ev +0.26  worst 0.16  | Incineroar: Fake Out → Chi-Yu  &  Flutter Mane: Moonblast → Tornadus
```

After the list, the engine walks through the top play against the opponent's most likely answer: who moves when, damage ranges, hit and KO chances, and HP at the end of the turn.

`ev` is the expected board value after the turn against the opponent's equilibrium play, `worst` is the value if the opponent picks the best answer to that exact play.

### Interactive mode (`--play`)

Play a game turn by turn without editing JSON:

```bash
npm run cli -- -t examples/my-team.txt -o examples/opp-sheet.txt -s examples/turn1.json --play --depth 2
```

```
vgc> rec
vgc> turn Fake Out Chi-Yu ; Moonblast Chi-Yu / Bleakwind Storm ; Dark Pulse Flutter Mane
vgc> hp opp Chi-Yu 20          # correct the HP you actually see
vgc> rec
vgc> turn Knock Off Tornadus ; Moonblast Chi-Yu / Protect ; Heat Wave
vgc> send Gholdengo            # their replacement after the knockout
vgc> save board.json
```

`turn` simulates what both sides did (who moves first, Protect, Choice lock, timers...) as a best guess; then fix what went differently with `hp`, `faint`, `status`, `boost`, `item`, `weather`, `terrain`, `tailwind`, `trickroom`, `screen`. `undo` reverts the last change, `help` lists everything.

### Play against the engine (web interface)

```bash
npm run play                                   # example Champions teams
npm run play -- my-team.txt opp-sheet.txt --depth 2 --port 3000
```

Open http://localhost:3000. You play your full team, the engine plays the open team sheet:

1. **Team preview**: click the 4 Pokémon you bring, in order (the first two lead). "Consiglio del motore" shows the engine's own pick. The bot picks its 4 in secret, sampling its leads from its preview mix.
2. **Turns**: pick a move and target (or a switch) for each active Pokémon, with Mega Evolution / Terastallization toggles, then confirm. The board shows HP bars, status, boosts, items, weather, terrain, Trick Room and side conditions; the log shows both sides' choices and the engine's account of the turn. "Suggerimento" shows what the engine would play for you.
3. **Pivot moves** (Parting Shot, U-turn, Volt Switch, Flip Turn): you pick who comes in when the move takes effect, mid-turn, after seeing what happened before it; moves after that point hit the Pokémon that came in.
4. **Knockouts**: pick who comes in; the bot picks its replacement at the same time.

The bot never needs your choice, so it works out its move (or replacement) while you are still choosing.

Every decision goes through the engine's search, for the bot and for the "Suggerimento" button alike: which 4 to bring and who leads, moves and targets, who comes in after a knockout, and who comes in with a pivot move (searched from the board at the moment the move takes effect). The suggestions only use the bot's open team sheet.

"Annulla" undoes the last turn or replacement. Bot depth (1-3) and style (always its top play, the default, or sampling from its mixed strategy, `--mix`) can be changed before the game, and you can paste other teams (Showdown export or CSV). The bot's team can be an open team sheet (its EVs are then guessed) or full sets with EVs / Stat Points: the engine plays with them, while the page only shows you the open sheet, and the "Suggerimento" hint is searched with the spreads guessed from the open sheet so it does not give them away.

Turns are played like a real game: every chance is rolled (one of the 16 damage rolls, accuracy, critical hits, secondary effects such as burns or stat drops, flinch, full paralysis, sleep lasting 1-3 turns, thawing, Protect chains and Speed ties). Untick "Casualità come in gara" (or pass `--no-luck`) to resolve turns in expectation instead, like the search does. The engine still plans with the expected-value simulation; `resolveTurn(state, actions, { rng })` is the random version.

#### Online version (GitHub Pages)

The same interface also runs with no server: `npm run build:web` bundles the engine into a Web Worker (`web/worker.ts`, built by `scripts/build-web.ts` with esbuild) and writes a static site to `dist-web/`. The page answers the same API calls in the browser, so nothing changes in how it plays. The `Deploy play interface to GitHub Pages` workflow publishes it on every push to `main` (the repository's Pages source must be set to "GitHub Actions"). The online version starts from the example Champions teams under the latest Champions regulation; paste other teams from the page. A game lives in the browser tab, so reloading the page starts over.

### Team preview (`--preview`)

Before the game, with only the two team sheets:

```bash
npm run cli -- -t examples/champions-team.txt -o examples/champions-opp-sheet.txt --preview
```

Every lead pair of mine (15) is played against every lead pair of theirs (15) with a one-turn search (`--depth 2` for more), and the resulting 15 × 15 game gives a lead mix for both players. The back two are the remaining Pokémon with the best one-on-one matchups against their team, weighting the opponent Pokémon that are unlikely to lead a bit more. On the example Champions sheets it leads Politoed + Archaludon (rain makes Electro Shot instant) and brings Charizard and Venusaur in the back.

### Replacements after a knockout

If a slot is empty when you run the engine (a Pokémon in `active` is marked `fainted`, or only one is listed while the bench has Pokémon left), it answers the replacement question instead: who to send in, scored by searching the next turn(s). Inside the look-ahead, replacements after every simulated knockout are chosen the same way, as a small simultaneous game for both players.

```bash
npm run cli -- -t examples/my-team.txt -o examples/opp-sheet.txt -s examples/replacement.json --depth 2
```

### Board description (`--state`)

```json
{
  "turn": 3,
  "field": { "weather": "Sun", "terrain": "Grassy", "trickRoom": 0 },
  "me": {
    "active": ["Incineroar", "Flutter Mane"],
    "bench": ["Rillaboom", "Urshifu-Rapid-Strike"],
    "tailwind": 0,
    "teraUsed": false,
    "pokemon": {
      "Incineroar": { "hp": 64, "notFresh": true },
      "Flutter Mane": { "hp": 100, "boosts": { "spa": -1 }, "notFresh": true }
    }
  },
  "opp": {
    "active": ["Chi-Yu", "Iron Hands"],
    "bench": ["Tornadus", "Gholdengo"],
    "tailwind": 2,
    "pokemon": { "Tornadus": { "fainted": true }, "Iron Hands": { "hp": 80, "status": "brn" } }
  }
}
```

- `hp` is a percentage. `megaEvolved: true` marks a Pokémon that has already Mega Evolved (`megaUsed: true` on a side if its Mega fainted). `notFresh: true` means it has been out for a turn already (Fake Out fails).
- On turn 1 the leads' Intimidate / weather / terrain are applied automatically unless boosts are listed.

### Spreadsheet (CSV) format

One row per Pokémon. Headers are matched loosely (case and punctuation ignored):
`Species, Nickname, Item, Ability, Nature, Tera Type, Level, HP EV … Spe EV, HP IV … Spe IV, Move 1 … Move 4`.
A single `EVs` / `IVs` column in Showdown style (`252 HP / 252 Atk`) and a `Moves` column separated by `/` also work.
See [`examples/my-team.csv`](examples/my-team.csv). Export from Excel / Google Sheets with "Download as CSV".

## Regulations

The rules of the format you play (who is legal, which items are banned, how moves and status work in
Champions) live in [`data/regulations/`](data/regulations), one JSON file per regulation. The current one is
**Champions Reg M-D** (`champions-reg-m-d.json`). With a Stat Points team the CLI uses the newest Champions
regulation automatically; `--reg <id>` picks another one and `--reg none` turns it off.

A regulation changes three things:

- **Move data**: Champions changes some moves (Rock Slide 95% accuracy and 20% flinch, Iron Head 20% flinch,
  Make It Rain -2 SpA, First Impression 100 BP, Freeze-Dry without freeze, ...). These are applied to the turn
  simulation and the damage calc.
- **Status rules**: full paralysis 1/8, sleep 1-3 turns (never wakes on the first attempt, always by the third),
  freeze thaws by the third turn.
- **Legality**: Pokémon, items and moves are checked against the regulation, plus Species and Item Clause.
  Problems are printed as warnings (the engine still runs).

### Updating to a new regulation

The data comes from [Pokémon Showdown](https://github.com/smogon/pokemon-showdown) (MIT licence), which
adds every official regulation within a few days of its release. The sync script downloads the format's
files from GitHub and reads them as text (it never runs them):

```bash
npm run sync:regulation -- --list                     # formats Showdown has now
npm run sync:regulation -- --format "[Gen 9 Champions] VGC 2026 Reg M-D" --id champions-reg-m-d
npm run sync:regulation -- --format "..." --id ... --ref <commit>   # pin an exact Showdown version
```

The script reports what it could not translate into data (moves, abilities and items whose Champions
changes are code, listed under `changedInCode` in the JSON). Those use the standard Scarlet/Violet behaviour.

## Self-play

`npm run selfplay -- examples/champions-team.txt examples/champions-opp-sheet.txt [depth] [maxTurns]` lets the engine play both sides from team preview to the end and prints every turn (choices, order, damage, HP). It is the quickest way to spot odd decisions or broken mechanics.

## Measuring strength (arena)

`npm run arena` plays bot-versus-bot games on **Pokémon Showdown's own simulator** (exact mechanics,
real damage rolls, crits and accuracy), with the two engine configurations swapping teams so a
stronger team does not decide the result. It prints the score and an Elo estimate.

```bash
# 2 turns of look-ahead against 1, over every pair of teams in the benchmark pool
npm run arena -- --a "depth=2" --b "depth=1" --pool examples/teams --games 112 --workers 4
# Damage-race evaluation, MCTS, opponent habits...
npm run arena -- --a "depth=2,eval=threat" --b "depth=2" --pool examples/teams --games 112 --workers 4
npm run arena -- --a "search=mcts,iter=3000,depth=3" --b "depth=2" --pool examples/teams --workers 4
```

Agent options: `depth`, `width`, `root`, `slot`, `chance`, `eval` (`v1`, `threat`, `nn`, `nn:<file>`, ...), `w.<feature>`,
`prior` (`nn`, `nn:<file>`: learnt policy prior for pruning), `pkeep`,
`search` (`matrix` | `mcts`), `iter`, `ms`, `sim` (`model` | `showdown`), `exploit`, `style` (`mix` | `best`).
The benchmark teams and their sources are in [examples/teams](examples/teams/SOURCES.md); results so far
are in [docs/benchmarks.md](docs/benchmarks.md).

## Neural networks

A value network (learnt evaluation of a board) and a policy prior (learnt ranking of the plays, for
pruning) are written in plain TypeScript and train on a CPU in minutes. The trained weights are in
`data/nn/value.json` and `data/nn/policy.json`; use them with `eval=nn` and `prior=nn`.

```bash
# 1. Self-play data on Showdown (training teams only; 13 teams are held out for testing).
#    One worker per core by default (--workers auto, capped at ~2 GB of memory each).
npx tsx scripts/gen-data.ts --games 800 --out data/nn/selfplay.jsonl --policy data/nn/policy.jsonl
# 2. Train, on the GPU with PyTorch (CUDA if available) ...
pip install -r training/requirements.txt   # pick the CUDA build of torch on pytorch.org
python training/train_torch.py value  --data "data/nn/selfplay-*.jsonl" --hidden 32 --out data/nn/value.json
python training/train_torch.py policy --data "data/nn/policy-*.jsonl" --out data/nn/policy.json
#    ... or in TypeScript on the CPU, no Python needed
npx tsx scripts/train-value.ts --data "data/nn/selfplay-*.jsonl" --hidden 32 --l2 0.001 --out data/nn/value.json
npx tsx scripts/train-policy.ts --data "data/nn/policy-*.jsonl" --out data/nn/policy.json
# 3. Measure
#    --split holdout: only the 13 test teams (every pair twice = 156 games); --split train --shuffle:
#    a random sample of training-team pairs (without --shuffle a short run only covers the first teams)
npm run arena -- --a "depth=2,eval=nn,prior=nn" --b "depth=2" --pool examples/teams --split holdout --games 312
npm run arena -- --a "depth=2,eval=nn,prior=nn" --b "depth=2" --pool examples/teams --split train --shuffle --games 312
# Or all three in a loop: self-play with the best network, retrain (GPU if PyTorch is there), gate, promote
npx tsx scripts/selfplay-loop.ts --iterations 5 --games 1600
```

Where the time goes: self-play and the arena are CPU work (Showdown's simulator and the search),
so they run one process per core. Training these networks takes seconds on a GPU and minutes on
a CPU. A bigger network (`--hidden 128,64`) trains just as fast on a GPU but slows the search,
because the bot evaluates it on the CPU at every leaf: measure it in the arena before keeping it.

The loop trains every new network from scratch on its last `--window` iterations, so each
iteration needs enough games on its own: with 53 training teams, aim for 50k+ positions (about
3,000 games) in the window. A full run on a 16-20 thread desktop (e.g. an i5 14th gen, ~2 GB of
memory per worker):

```bash
# bootstrap with fast v1 games (~2-3x the speed of network games), as iteration 1 of the loop
npx tsx scripts/gen-data.ts --games 4000 --agents "depth=1;depth=2" --seed 300000 \
  --out data/nn/loop/selfplay-1.jsonl --policy data/nn/loop/policy-1.jsonl
# then the loop from iteration 2 (create data/nn/loop/value-1.json first, e.g. a copy of value.json,
# so the loop counts iteration 1 as done); gate on 312 shuffled training-team games
npx tsx scripts/selfplay-loop.ts --iterations 4 --games 3000 --gate-games 312 --window 3
# finally measure the best network on the held-out teams (--split holdout --games 312)
```

Results are in [docs/benchmarks.md](docs/benchmarks.md#neural-networks-value-network-and-policy-prior).

## Library use

```ts
import { parseTeam, buildBoard, recommend } from 'vgc-engine';

const built = buildBoard(parseTeam(myText), parseTeam(oppText), {
  me: { active: ['Incineroar', 'Flutter Mane'] },
  opp: { active: ['Tornadus', 'Chi-Yu'] },
});
const rec = recommend(built.state, { opponentSpreads: built.opponentSpreads, switches: true });
```

## Limitations (v0.1)

- Look-ahead is pruned: plays outside the kept candidates are not explored deeper.
- Expected-value resolution: no sampling of crits, damage rolls or secondary effect chances beyond flinch. Status effects apply when they are more likely than not.
- Champions changes that are code rather than numbers (listed in `changedInCode` of the regulation file) use the standard behaviour.
- Not modelled yet: Encore, Ally Switch, Pollen Puff on an ally, resist berries being used up, most item-triggered abilities.

Game data and damage formulas come from the open-source `@pkmn/dex` and `@smogon/calc` packages. No copyrighted assets are included.
