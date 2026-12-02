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
