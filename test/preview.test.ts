import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { matchupScore, recommendPreview } from '../src/search/preview.js';

const mine = applyStatSystem(parseTeamRaw(readFileSync('examples/champions-team.txt', 'utf8'))).team;
const opp = applyStatSystem(parseTeamRaw(readFileSync('examples/champions-opp-sheet.txt', 'utf8')), 'sp').team;

describe('team preview', () => {
  it('scores one-on-one matchups from both sides', () => {
    const zard = mine.find((m) => m.species === 'Charizard')!;
    const tea = opp.find((m) => m.species === 'Sinistcha')!;
    const chomp = opp.find((m) => m.species === 'Garchomp')!;
    expect(matchupScore(zard, tea, 'sp')).toBeGreaterThan(0);
    expect(matchupScore(zard, tea, 'sp')).toBeGreaterThan(matchupScore(zard, chomp, 'sp'));
  });

  it('picks 4 distinct Pokémon and a lead mix that sums to 1', () => {
    const pv = recommendPreview(mine, opp, { statSystem: 'sp', width: 3 });
    expect(new Set(pv.bring).size).toBe(4);
    expect(pv.bring.slice(0, 2)).toEqual(pv.leads[0].leads);
    expect(pv.leads).toHaveLength(15);
    expect(pv.leads.reduce((a, l) => a + l.probability, 0)).toBeCloseTo(1);
    expect(pv.opponentLeads.reduce((a, l) => a + l.probability, 0)).toBeCloseTo(1);
    // 15 x 15 lead matchups, each searched: about 5 s on a CI runner, so the default 5 s is too tight.
  }, 30_000);
});
