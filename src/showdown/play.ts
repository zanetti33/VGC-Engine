import { bring, decide, sample, searchOptions, type Agent, type Decision, type GameResult } from '../arena/match.js';
import { seededRng } from '../battle/random.js';
import { activePokemon, isUp, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import type { StatSystem } from '../format.js';
import { recommendReplacement } from '../search/recommend.js';
import type { TeamMember } from '../types.js';
import { ShowdownBattle } from './referee.js';
import { OpponentModel } from '../search/opponent-model.js';

const nameOf = (m: TeamMember) => m.nickname ?? m.species;

/**
 * Play one game on Pokémon Showdown's simulator: the two agents decide on the engine's model of
 * the board, Showdown resolves every turn with its exact mechanics and luck.
 */
export function playShowdownGame(
  teams: [TeamMember[], TeamMember[]],
  agents: [Agent, Agent],
  system: StatSystem,
  seed: number,
  opts: {
    maxTurns?: number;
    log?: (line: string) => void;
    teamKeys?: [string, string];
    /** Called at every move decision with the board and the search values (side 0's view). */
    onDecision?: (s: BattleState, values: (number | undefined)[], decisions: (Decision | undefined)[]) => void;
  } = {},
): GameResult {
  const rng = seededRng(seed);
  const keys = opts.teamKeys ?? ['a', 'b'];
  const names: [string[], string[]] = [
    bring(teams[0], teams[1], system, agents[0], rng, `${keys[0]}>${keys[1]}`),
    bring(teams[1], teams[0], system, agents[1], rng, `${keys[1]}>${keys[0]}`),
  ];
  const brought = names.map((list, side) => list.map((n) => teams[side].find((m) => nameOf(m) === n)!)) as [TeamMember[], TeamMember[]];
  opts.log?.(`Bring: ${names[0].join(', ')}  vs  ${names[1].join(', ')}`);
  const game = ShowdownBattle.create(brought, system, seed);
  const tera = system === 'ev';
  const maxTurns = opts.maxTurns ?? 40;
  let logged = 0;
  const models = [new OpponentModel(), new OpponentModel()];

  for (let step = 0; step < maxTurns * 4 && !game.ended && game.battle.turn <= maxTurns; step++) {
    const s = game.state;
    const req: [string, string] = [game.request(0), game.request(1)];
    if (req[0] === 'switch' || req[1] === 'switch') {
      for (const side of [0, 1] as SideID[]) {
        if (req[side] !== 'switch') continue;
        game.chooseSwitches(side, (slots: SlotID[]) => {
          const agent = agents[side];
          const r = recommendReplacement(s, { ...searchOptions(agent, s, tera, seed + step), depth: 1 });
          const list = side === 0 ? r.mine : r.opponent;
          const pick = agent.style === 'best' ? list[0].choice : sample(list.map((x) => ({ probability: x.probability, v: x.choice })), rng);
          return pick.slice(0, slots.length);
        });
      }
    } else if (req[0] === 'move' || req[1] === 'move') {
      const decisions = ([0, 1] as SideID[]).map((side) =>
        req[side] === 'move' ? decide(agents[side], side, s, tera, seed * 31 + step, rng, game, models[side]) : undefined,
      );
      const actions = decisions.map((d) => d?.action);
      opts.onDecision?.(s, decisions.map((d) => d?.value), decisions);
      if (actions[1]) models[0].observe(actions[1], decisions[0]?.expected);
      if (actions[0]) models[1].observe(actions[0], decisions[1]?.expected);
      if (opts.log) {
        const who = (side: SideID) => [0, 1].map((slot) => activePokemon(s, side, slot as SlotID)?.set.species ?? '-').join(' + ');
        opts.log(`Turn ${game.battle.turn}: ${who(0)} vs ${who(1)}`);
      }
      for (const side of [0, 1] as SideID[]) if (actions[side]) game.chooseMoves(side, actions[side]!);
    } else break;
    game.afterStep();
    if (opts.log) {
      const lines = game.log().slice(logged);
      logged = game.log().length;
      for (const l of lines) if (/^\|(move|switch|-damage|faint|-heal|-status|-boost|-unboost|-weather|-fieldstart|-sidestart|cant|-crit|-miss|-supereffective|-mega|detailschange)\|/.test(l)) opts.log('  ' + l);
    }
  }
  const left: [number, number] = [0, 1].map((side) => game.state.sides[side].team.filter(isUp).length) as [number, number];
  let winner = game.winner;
  if (!game.ended) {
    const hp = (side: SideID) => game.state.sides[side].team.reduce((a, p) => a + (isUp(p) ? p.hp / p.stats.hp : 0), 0);
    winner = left[0] !== left[1] ? (left[0] > left[1] ? 0 : 1) : Math.abs(hp(0) - hp(1)) > 0.05 ? (hp(0) > hp(1) ? 0 : 1) : undefined;
  }
  return { winner, turns: game.battle.turn, left };
}
