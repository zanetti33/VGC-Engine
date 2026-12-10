# Benchmarks

All games are played on **Pokémon Showdown's simulator** (npm `pokemon-showdown` 0.11.11, Champions
mod, doubles, level 50) with real luck. The two engine configurations swap teams within each pair of
games, and alternate sides, so a stronger team does not decide the result. Both bots see both full
team sheets (open team sheets plus the most likely spreads). ± is a 95% interval.

"Pool" = every pair of different teams among the 8 benchmark teams: the two Champions examples plus
the six tournament winners in [examples/teams](../examples/teams/SOURCES.md) (sun, rain, sand, Trick
Room, Tailwind, Shadow Tag). "Mirror" = Lorenzo's example team against itself.

Measured 2 December 2026, branch `bot-strength`. Reproduce with `npm run arena -- --a "<A>" --b "<B>" ...`.

| A | B | Teams | Games | A scores |
|---|---|---|---|---|
| depth=2 | depth=1 | mirror | 60 | **70.0% ± 11.6** (+147 Elo) |
| depth=2 | depth=1 | pool | 112 | **62.5% ± 9.0** (+89 Elo) |
| depth=2, chance=4 (sampled luck) | depth=2 | mirror (engine model as referee) | 40 | 50.0% ± 15.5 |
| depth=1, chance=8 | depth=1 | mirror (engine model as referee) | 60 | 46.7% ± 12.6 |
| depth=2, eval=v2 (weights fitted by logistic regression on self-play) | depth=2 | mirror (model) | 60 | 30.0% ± 11.6 |
| depth=2, w.speed=0.04 | depth=2 | mirror | 100 | 40.0% ± 9.6 |
| depth=2, w.pressure=0.04 | depth=2 | mirror | 100 | 44.0% ± 9.7 |
| depth=2, eval=threat (damage race, weight 0.6) | depth=2 | pool | 112 | 55.4% ± 9.2 |
| depth=2, eval=threat12 (weight 1.2) | depth=2 | pool | 108 | 50.9% ± 9.4 |
| depth=3, slot=4 (fast pruning) | depth=2 | mirror | 40 | 40.0% ± 15.2 |
| depth=3, slot=4, eval=threat | depth=2 | pool | 56 | 53.6% ± 13.1 |
| depth=2, exploit=1 (opponent habits) | depth=2, style=best | pool | 56 | 51.8% ± 13.1 |
| depth=2 | depth=2, style=best | pool | 56 | 53.6% ± 13.1 |
| MCTS, 3000 iterations, 3 turns, engine model | depth=2 | mirror | 60 | 40.0% ± 12.4 |
| MCTS, 3000 iterations, 3 turns, engine model, eval=threat | depth=2 | pool | 50 | 50.0% ± 13.9 |
| MCTS, 300 iterations, 2 turns, Showdown simulator, eval=threat | depth=2 | pool | 56 | 26.8% ± 11.6 |

## What this says

- Looking 2 turns ahead is clearly better than 1. Nothing else tried so far is clearly better than
  the current 2-turn matrix search with the hand-set evaluation: every other result is inside its
  error bars, or worse.
- The damage-race evaluation is the most promising lead (55% at depth 2, 54% at depth 3), but
  needs a few hundred more games to confirm.
- Sampling luck at the root does not help: the evaluation is almost linear in HP and "fainted",
  so the average of sampled outcomes is close to the outcome of the average.
- Fitting evaluation weights on outcomes (logistic regression) predicts winners better (85% vs 74%
  on held-out positions) but plays worse: correlations such as "still holding an item" are not
  causes, and the search exploits them.
- MCTS on the engine model plays even with the matrix search; on Showdown's exact simulator it is
  ~100x slower per simulated turn and too shallow with a few seconds per move. A learnt value
  function (see ROADMAP "Next") is the usual way to make it competitive.
- The example matchup (Lorenzo's team vs the example opponent sheet) is lopsided on Showdown: the
  example team wins about 90% of games whichever bot plays it.

## Neural networks (value network and policy prior)

Pure TypeScript networks (no dependencies), trained on CPU from self-play on Showdown's simulator.
The results below were measured on a pool of 18 teams, 4 of them (trap-nava, trickroom-yukihiro,
rain-tricki, balance-okaime) never used for training. The pool now has 66 teams (48 Reg M-D top 8s
added), 13 of them held out: see [SOURCES.md](../examples/teams/SOURCES.md#training-and-test-split).
The shipped networks are still the ones trained on the small pool; a first retraining on the
larger pool did not beat them (see "Retraining on the 66-team pool" below).

- **Value network** (`eval=nn`): 126 board features (HP, status, boosts, speed order, best hit
  each way between every pair of active Pokémon, bench threats, field, damage race) → 32 → 1.
  Target: ½·game result + ½·search value. Generation 1 is trained on 2,400 games between depth-1
  and depth-2 v1 agents; generation 2 adds 800 games where the generation-1 network plays itself
  and v1 (54k positions in all).
- **Policy prior** (`prior=nn`): scores each joint action (what each slot does, expected damage,
  KOs, Protect, speed control, switches) on the board; trained on 11.7k search decisions to predict
  the depth-2 search's equilibrium. Below the root it keeps the most likely `2·width` joint actions
  (or `pkeep`) before the usual pruning.

| A | B | Teams | Games | A scores |
|---|---|---|---|---|
| depth=2, eval=nn (generation 1) | depth=2 | pool | 160 | 53.8% ± 7.7 |
| depth=2, eval=nn (generation 2) | depth=2 | pool | 160 | **55.0% ± 7.7** (+35 Elo) |
| depth=2, eval=nn (generation 2) | depth=2 | held-out teams only | 119 | 51.3% ± 9.0 |
| depth=2, prior=nn | depth=2 | pool | 160 | 50.0% ± 7.7, at half the search time |
| depth=2, eval=nn (gen 2), prior=nn | depth=2 | pool | 160 | 54.4% ± 7.7 |
| depth=3, eval=nn, prior=nn, pkeep=5 | depth=2, eval=nn | pool | 80 | 53.8% ± 10.9 (about 3x the time per move) |

On held-out positions the value network predicts the winner 73.5% of the time, against 69.3% for
the hand-set evaluation. The search with it is about 1.7x slower (encoding a board costs ~85 µs).

What this says:

- The value network is a small, consistent gain on the training teams (54-55% over two
  generations, +30-35 Elo), but on teams it has never seen it is even with v1: with 19 teams it
  partly learns the teams rather than the game. More teams (the meta gauntlet) and more games are
  the way to make it generalise.
- The policy prior does not change the strength at depth 2 but halves the work, which is what
  makes deeper search affordable: depth 3 with the prior scores 53.8% against depth 2 with the
  same network (80 games, not yet significant).
- Self-play is the bottleneck (about 40 games a minute with v1 agents, 20 with the network at
  depth 2, on 4 cores); the networks themselves train in minutes on a CPU. A GPU would not help at this size; more CPU
  cores would (see `scripts/selfplay-loop.ts`).

### Retraining on the 66-team pool (December 2026, reduced run)

A reduced run on 4 cores: 1,600 games between depth-1 and depth-2 v1 agents plus 576 games where
generation 2 plays v1, all on the 53 training teams (34k positions, 35k policy decisions), then a
new value network (126 → 32 → 1, trained from scratch) and policy prior. Both networks were
measured against v1 on the same 312 games (same seeds, team pairs and sides): every pair of the 13
held-out teams played twice with the teams swapped, and 156 random pairs of training teams
(`arena.ts --split holdout` / `--split train --shuffle`).

| A | B | Teams | Games | A scores |
|---|---|---|---|---|
| depth=2, eval=nn (generation 2, shipped) | depth=2 | 13 held-out teams | 312 | **54.8% ± 5.5** (+34 Elo) |
| depth=2, eval=nn (retrained on the new pool) | depth=2 | 13 held-out teams | 312 | 50.0% ± 5.5 |
| depth=2, eval=nn (generation 2, shipped) | depth=2 | 53 training teams | 312 | 52.9% ± 5.5 |
| depth=2, eval=nn (retrained on the new pool) | depth=2 | 53 training teams | 312 | 47.8% ± 5.5 |

Paired on the same games, the retrained network scores 4.8 ± 6.2 points less than generation 2 on
the held-out teams and 5.1 ± 6.6 less on the training teams. On held-out positions it predicts the
winner 73.7% of the time (v1: 71.3%), about as well as generation 2 did on the old pool.

What this says:

- The shipped network does generalise: 54.8% against v1 on 13 teams it has never seen, all but four
  of them from a newer regulation, and 53.9% ± 3.9 over all 624 games. The earlier 51.3% on 4
  held-out teams (119 games, ± 9.0) was within the noise.
- More teams with fewer games does not help: the retrained network saw 2,176 games spread over 53
  teams (about 40 per team) against 3,200 games over 15 teams, and a network trained from scratch
  on that is weaker. More teams need proportionally more games: see the full-run settings in the
  README.
- The retrained policy prior was not measured in the arena; with the same caveat on data volume it
  is not shipped either (its top-5 hit rate is 65.8%, chance 36.1%).
- Self-play with the network at depth 2 ran at ~13 games a minute on 4 cores on this pool, the
  arena at ~12; v1 self-play (depth 1/2) at ~50.
