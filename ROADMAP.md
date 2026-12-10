# Roadmap

The engine answers one question: **given the current board, what should my two active Pokémon do this turn?**
It knows everything about my team and only the open team sheet (species, ability, item, moves, Tera type, nature where given) about the opponent's.

## Milestones

### M1: Inputs (done in v0.1)
- [x] Parse Showdown export format for my full team (EVs, IVs, nature, Tera type, level).
- [x] Parse the opponent's open team sheet in the same format (EVs/IVs omitted).
- [x] Parse a CSV spreadsheet export of a team (one row per Pokémon).
- [x] Validate species, moves, items and abilities against game data and report typos.
- [x] Pokémon Champions Stat Points (32 per stat, 66 total), auto-detected, for my team and inferred opponent spreads.

### M2: Damage calculation (done in v0.1)
- [x] Wrap `@smogon/calc` (Gen 9, doubles) for every attacker × move × target.
- [x] Doubles rules: spread-move 0.75× modifier, Helping Hand, screens, weather, terrain, Tailwind, Trick Room.
- [x] Expected damage = mean roll × accuracy, plus min/max and KO chances for reporting.

### M3: Opponent stat inference (basic in v0.1)
- [x] Heuristic spreads from nature + base stats + moveset (attacker / bulky attacker / support).
- [x] Several weighted candidate spreads per Pokémon, so the search is robust to the unknown EVs.
- [ ] User-supplied overrides (`spreads.json`) for known common spreads.
- [ ] Import usage statistics (e.g. Smogon chaos JSON) for the most common real spreads.
- [ ] Bayesian update of spread weights from observed damage and speed order during the game.

### M4: Battle state and turn resolution (basic in v0.1)
- [x] Board state: 2 actives per side, bench, HP, status, boosts, field conditions.
- [x] Action enumeration: each move with each legal target, Protect variants, switches.
- [x] Turn order: priority, Speed, Tailwind, Trick Room, Choice Scarf, paralysis.
- [x] Expected-value turn resolution (Protect, Fake Out flinch, fainted Pokémon don't act, retargeting).
- [x] Tera as an action modifier for both sides (`--tera`).
- [x] Mega Evolution as an action modifier (forme, ability and Speed change the same turn, once per side).
- [x] Two-turn moves (Electro Shot outside rain, Solar Beam outside sun, Meteor Beam, Power Herb).
- [x] Intimidate and weather/terrain abilities on switch-in, Ruin abilities, Booster Energy.
- [x] Stat-changing moves and secondaries, status moves, drain/recoil, burn/poison/Leftovers/Grassy Terrain residuals.
- [x] Redirection (Follow Me, Rage Powder), Wide Guard, Quick Guard, Taunt, Choice lock, Assault Vest.
- [x] Item consumption (Focus Sash, Sitrus Berry, Power Herb, Knock Off), weather and terrain moves with durations.
- [x] Gen 8+ dynamic Speed order, Sucker Punch, Prankster vs Dark, Psychic Terrain, pivot moves, Regenerator.
- [x] Commander (Tatsugiri inside Dondozo: +2 to every stat, cannot be hit, act or switch until Dondozo faints).
- [x] Reg M-D abilities: Unburden and terrain seeds, Mega abilities missing from @pkmn/dex (Water Compaction, Special Order), Spicy Spray, Piercing Drill / Champions Unseen Fist, Shadow Tag, Fairy Aura, Friend Guard, Steely Spirit, Supreme Overlord, Emergency Exit, Zero to Hero, Disguise, Moxie, Speed Boost, Trace, Download, Costar, Hospitality and more.
- [x] Disable and Cursed Body, Toxic Spikes and Toxic Debris, Imposter (Transform), Illusion (shown in the play page; the search still knows who is who).
- [ ] Encore, Ally Switch, Pollen Puff on an ally, resist berries used up.

### M5: Search (basic in v0.1)
- [x] Simultaneous-move payoff matrix: my joint actions × opponent joint actions.
- [x] Solve with a mixed-strategy Nash equilibrium (regret matching) and report the maximin (safest) play too.
- [x] Board evaluation: HP fraction, Pokémon remaining, speed control, Tera still available.
- [x] Multi-turn look-ahead (`--depth`) with action pruning (top-k joint actions per side).
- [x] Search the replacement after a knockout (simultaneous choice for both players), and recommend it from the CLI.
- [ ] Time-budgeted iterative deepening, and caching repeated positions.
- [x] Chance nodes: sample this turn's luck (`chance`), measured no stronger than expected values.
- [x] Faster pruning (`slotWidth`) so 3 turns take ~10 s instead of 20 s.
- [x] Damage-race / threat-matrix evaluation that recognises decided games (`threatEvaluator`).
- [x] Monte Carlo tree search (decoupled UCT) on the engine model or on Showdown's simulator.
- [x] Opponent habits learnt during a game (`OpponentModel`).
- [x] Team preview: lead mix from a 15 × 15 lead game, back line from one-on-one matchups (`--preview`).
- [ ] Team preview: search the back line together with the leads instead of the matchup heuristic.

### M5b: Regulations
- [x] Regulation files generated from Pokémon Showdown (`npm run sync:regulation`), Champions Reg M-D included.
- [x] Champions move changes, status rules (paralysis 1/8, sleep and freeze of at most 3 turns) and legality checks.
- [ ] Model the Champions changes that are code (Fake Out, Encore, Disable, some abilities).
- [ ] Scheduled CI job that runs the sync and opens a PR when Showdown's data changes.

### M5c: Measuring strength
- [x] Arena: bot-vs-bot games on Showdown's simulator with real luck, teams swapped between the
  agents, Elo estimate (`npm run arena`). Results in [docs/benchmarks.md](docs/benchmarks.md).
- [x] Benchmark pool: tournament-winning Champions teams of different archetypes (`examples/teams`).

### Next (queued, in this order of discussion)
- [ ] **Meta gauntlet as the main benchmark**: a larger pool of top tournament teams, updated each
  regulation; self-play only to generate training data.
- [ ] **Opponent prediction from Showdown replays** (older regulations included): how often humans
  pick each kind of play in each kind of position. Used only to predict the opponent; the bot's own
  decisions stay game-theoretic and do not imitate humans.
- [x] **Value network, then policy network**, following the neural-network research report
  (https://claude.ai/artifact/SuBqmR4g1nxcBqR4LvTAVY): a learnt evaluation for the leaves
  (`eval=nn`), learnt move priors for pruning (`prior=nn`), and a self-play loop that retrains and
  gates new networks (`scripts/selfplay-loop.ts`). Small gain on the training teams, even on unseen
  teams so far: see docs/benchmarks.md.
- [ ] More self-play generations on the 66-team pool. The shipped network already scores 54.8%
  against v1 on the 13 held-out teams; a reduced retraining (2.2k games) was weaker, so the next
  step is a full run with ~3k games per iteration (README, "Neural networks").
- [ ] **Team-building engine** on top of the gauntlet and the engine.

### M6: Interfaces
- [x] CLI: `vgc-engine --team my.txt --opp opp.txt --state state.json`.
- [x] Turn walkthrough of the recommended play (order, damage ranges, KO chances, end-of-turn HP).
- [x] Interactive mode that updates the board turn by turn (`--play`), with undo and save.
- [x] Pokémon Showdown's simulator as referee for bot-vs-bot games (`npm run arena`).
- [ ] Small web UI.

## Architecture

```
src/
  parse/     Showdown paste and CSV parsers  -> TeamMember[]
  infer/     opponent spread inference      -> weighted candidate spreads
  calc/      @smogon/calc wrapper           -> damage ranges, KO chances
  battle/    board state, actions, turn order, turn resolution
  eval/      board evaluation
  search/    payoff matrix, Nash / maximin solvers, recommendation
  regulation/ Showdown data parser, regulation files, Champions mechanics, legality
  showdown/  Showdown's simulator as referee and as an MCTS simulator
  arena/     bot-vs-bot games and agent definitions (scripts/arena.ts, scripts/tune-eval.ts)
  cli.ts     command-line entry point
```

## Non-goals
- No copyrighted assets (sprites, music). Game data comes from the open-source `@pkmn/dex` and `@smogon/calc` packages.
