import { describe, expect, it } from 'vitest';
import { buildBoard } from '../src/battle/setup.js';
import { effectiveSpeed } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';

const mon = (species: string, ability: string, item: string, moves: string[]) =>
  `${species} @ ${item}\nAbility: ${ability}\nLevel: 50\nEVs: 252 HP / 252 Atk / 252 SpA / 4 Spe\nHardy Nature\n${moves.map((m) => `- ${m}`).join('\n')}`;

describe('White Herb', () => {
  it('resets an Intimidate drop on the lead and Unburden then doubles Speed (issue #24)', () => {
    const a = parseTeam([mon('Staraptor', 'Intimidate', 'Choice Band', ['Close Combat']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])].join('\n\n'));
    const b = parseTeam([mon('Sneasler', 'Unburden', 'White Herb', ['Fake Out']), mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz'])].join('\n\n'));
    const { state } = buildBoard(a, b, { me: { active: [a[0].species, a[1].species] }, opp: { active: [b[0].species, b[1].species] } });
    const sneasler = state.sides[1].team[0];
    expect(sneasler.boosts.atk ?? 0).toBe(0);
    expect(sneasler.set.item).toBeUndefined();
    expect(sneasler.unburden).toBe(true);
    expect(effectiveSpeed(state, 1, sneasler)).toBeGreaterThan(sneasler.stats.spe);
  });

  it('is kept when nothing was lowered', () => {
    const a = parseTeam([mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer']), mon('Garchomp', 'Rough Skin', 'Life Orb', ['Earthquake'])].join('\n\n'));
    const b = parseTeam([mon('Sneasler', 'Unburden', 'White Herb', ['Fake Out']), mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz'])].join('\n\n'));
    const { state } = buildBoard(a, b, { me: { active: [a[0].species, a[1].species] }, opp: { active: [b[0].species, b[1].species] } });
    expect(state.sides[1].team[0].set.item).toBe('White Herb');
  });
});
