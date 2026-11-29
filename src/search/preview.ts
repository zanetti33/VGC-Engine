import { buildBoard } from '../battle/setup.js';
import { activePokemon } from '../battle/state.js';
import { effectiveSpeed } from '../battle/turn.js';
import { damage } from '../calc/damage.js';
import { moveInfo } from '../data.js';
import type { StatSystem } from '../format.js';
import type { TeamMember } from '../types.js';
import { nodeValue, type SearchStats } from './lookahead.js';
import { solveZeroSum } from './nash.js';

export interface PreviewOptions {
  statSystem?: StatSystem;
  /** Turns searched for each lead matchup (default 1). */
  depth?: number;
  /** Candidate joint actions per side inside each lead matchup (default 4). */
  width?: number;
  mega?: boolean;
  tera?: boolean;
  /** How many Pokémon each player brings (default 4). */
  bring?: number;
}

export interface LeadOption {
  leads: [number, number];
  names: string[];
  probability: number;
  expected: number;
  worstCase: number;
}

export interface PreviewRecommendation {
  /** My best leads, as an equilibrium mix over lead pairs. */
  leads: LeadOption[];
  /** Opponent leads, most likely first. */
  opponentLeads: LeadOption[];
  /** Recommended Pokémon to bring: the most likely lead pair plus the best back line. */
  bring: number[];
  bringNames: string[];
  /** One-on-one matchup score of each of my Pokémon against the opponent's team (higher is better). */
  matchups: { name: string; score: number }[];
  stats: SearchStats;
}

function pairs(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.push([i, j]);
  return out;
}

const label = (m: TeamMember) => m.nickname ?? m.species;

/**
 * One-on-one score of `mine` against `theirs`: the best share of HP each side can take off the
 * other in one hit (capped at 100%), with the faster Pokémon's damage counted in full and the
 * slower one's discounted.
 */
export function matchupScore(mine: TeamMember, theirs: TeamMember, statSystem: StatSystem = 'ev'): number {
  const { state } = buildBoard([mine], [theirs], { me: { active: [mine.species] }, opp: { active: [theirs.species] }, applyLeadAbilities: false }, { statSystem });
  const a = activePokemon(state, 0, 0)!;
  const b = activePokemon(state, 1, 0)!;
  const best = (side: 0 | 1, atk: typeof a, def: typeof a) =>
    Math.min(
      1,
      Math.max(
        0,
        ...atk.set.moves
          .filter((mv) => moveInfo(mv).category !== 'Status')
          .map((mv) => damage(state, side, atk, def, mv, { multipleTargets: false }).mean / def.stats.hp),
      ),
    );
  const dealt = best(0, a, b);
  const taken = best(1, b, a);
  const iAmFaster = effectiveSpeed(state, 0, a) > effectiveSpeed(state, 1, b);
  return (iAmFaster ? 1 : 0.8) * dealt - (iAmFaster ? 0.8 : 1) * taken;
}

/** Team preview: which two to lead with and which four to bring. */
export function recommendPreview(myTeam: TeamMember[], oppTeam: TeamMember[], opts: PreviewOptions = {}): PreviewRecommendation {
  const stats: SearchStats = { nodes: 0, resolutions: 0 };
  const myLeads = pairs(myTeam.length);
  const oppLeads = pairs(oppTeam.length);
  const look = { depth: opts.depth ?? 1, width: opts.width ?? 4, iterations: 300, mega: opts.mega ?? true, tera: opts.tera };

  const M = myLeads.map(([a, b]) =>
    oppLeads.map(([c, d]) => {
      const { state } = buildBoard(
        myTeam,
        oppTeam,
        {
          me: { active: [myTeam[a].species, myTeam[b].species], bench: [] },
          opp: { active: [oppTeam[c].species, oppTeam[d].species], bench: [] },
        },
        { statSystem: opts.statSystem },
      );
      return nodeValue(state, look.depth, look, stats);
    }),
  );
  const sol = solveZeroSum(M, 3000);

  const leads: LeadOption[] = myLeads
    .map((l, i) => ({
      leads: l,
      names: l.map((x) => label(myTeam[x])),
      probability: sol.row[i],
      expected: M[i].reduce((acc, v, j) => acc + v * sol.col[j], 0),
      worstCase: Math.min(...M[i]),
    }))
    .sort((x, y) => y.probability - x.probability || y.expected - x.expected);
  const opponentLeads: LeadOption[] = oppLeads
    .map((l, j) => ({
      leads: l,
      names: l.map((x) => label(oppTeam[x])),
      probability: sol.col[j],
      expected: M.reduce((acc, r, i) => acc + r[j] * sol.row[i], 0),
      worstCase: Math.max(...M.map((r) => r[j])),
    }))
    .sort((x, y) => y.probability - x.probability);

  // Back line: the remaining Pokémon with the best one-on-one matchups against their whole team,
  // weighting the opponent Pokémon that are not expected to lead a bit higher (they come in later).
  const oppLeadWeight = oppTeam.map((_, i) => opponentLeads.reduce((a, l) => a + (l.leads.includes(i) ? l.probability : 0), 0));
  const matchups = myTeam.map((m) => ({
    name: label(m),
    score: oppTeam.reduce((acc, o, i) => acc + (1.5 - oppLeadWeight[i]) * matchupScore(m, o, opts.statSystem), 0) / oppTeam.length,
  }));
  const bringCount = Math.min(opts.bring ?? 4, myTeam.length);
  const lead = leads[0].leads;
  const back = myTeam
    .map((_, i) => i)
    .filter((i) => !lead.includes(i))
    .sort((x, y) => matchups[y].score - matchups[x].score)
    .slice(0, Math.max(0, bringCount - 2));
  const bring = [...lead, ...back];
  return { leads, opponentLeads, bring, bringNames: bring.map((i) => label(myTeam[i])), matchups, stats };
}
