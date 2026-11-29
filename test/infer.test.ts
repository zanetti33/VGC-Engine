import { describe, expect, it } from 'vitest';
import { inferRole, inferSpreads } from '../src/infer/spreads.js';
import type { TeamMember } from '../src/types.js';

const set = (p: Partial<TeamMember>): TeamMember => ({ species: 'Chi-Yu', level: 50, moves: [], ...p });

describe('spread inference', () => {
  it('treats a Modest special attacker as max SpA with 0 Atk IVs', () => {
    const spreads = inferSpreads(set({ nature: 'Modest', moves: ['Heat Wave', 'Dark Pulse', 'Snarl', 'Protect'] }));
    expect(spreads.length).toBeGreaterThan(1);
    expect(spreads.reduce((a, s) => a + s.weight, 0)).toBeCloseTo(1);
    for (const s of spreads) {
      expect(s.evs.spa).toBeGreaterThan(0);
      expect(s.evs.atk).toBe(0);
      expect(s.ivs.atk).toBe(0);
      expect(Object.values(s.evs).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(510);
    }
  });

  it('detects Trick Room sets from a Speed-lowering nature', () => {
    const m = set({ species: 'Iron Hands', nature: 'Brave', moves: ['Drain Punch', 'Fake Out'] });
    expect(inferRole(m).trickRoom).toBe(true);
    expect(inferSpreads(m).every((s) => s.ivs.spe === 0 && s.evs.spe === 0)).toBe(true);
  });

  it('keeps known EVs as a single certain spread', () => {
    const spreads = inferSpreads(set({ nature: 'Timid', evs: { spa: 252, spe: 252, hp: 4 }, moves: ['Heat Wave'] }));
    expect(spreads).toHaveLength(1);
    expect(spreads[0].weight).toBe(1);
  });

  it('guesses a nature when the sheet omits it', () => {
    const [s] = inferSpreads(set({ species: 'Urshifu-Rapid-Strike', moves: ['Surging Strikes', 'Close Combat'] }));
    expect(s.nature).toBe('Jolly');
  });
});
