import ps from 'pokemon-showdown';
import type { Action, JointAction } from '../battle/actions.js';
import { buildBoard } from '../battle/setup.js';
import { cloneState } from '../battle/state.js';
import { loseItem, type BattlePokemon, type BattleState, type SideID, type SlotID, type Status, type Terrain, type Weather } from '../battle/state.js';
import { megaEvolve } from '../battle/turn.js';
import { dex, megaForme } from '../data.js';
import type { StatSystem } from '../format.js';
import type { StatsTable, TeamMember } from '../types.js';

/**
 * A real battle run by Pokémon Showdown's own simulator (exact mechanics and luck), with the
 * engine's board model kept in sync with it after every step. The engine decides on the synced
 * model; Showdown decides what actually happens.
 */

// The package is CommonJS: take the classes from its default export.
const { Battle, Dex: PSDex, PRNG } = ps;
type PSBattle = InstanceType<typeof Battle>;
// Showdown's runtime objects (typed loosely: only a few fields are read).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PSPokemon = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PSSide = any;

const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'] as const;
const nameOf = (m: TeamMember) => m.nickname ?? m.species;
const toID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A team member as a Showdown set. Champions sets carry Stat Points in the EV field. */
export function toShowdownSet(m: TeamMember, system: StatSystem) {
  const evs = {} as StatsTable;
  for (const s of STATS) {
    if (system === 'sp') {
      const ev = m.evs?.[s] ?? 0;
      // Stat Points n are stored as 8n - 4 EVs by the engine (see format.ts).
      evs[s] = Math.max(0, Math.min(32, m.statPoints?.[s] ?? (ev > 0 ? Math.round((ev + 4) / 8) : 0)));
    } else evs[s] = m.evs?.[s] ?? 0;
  }
  const ivs = {} as StatsTable;
  for (const s of STATS) ivs[s] = m.ivs?.[s] ?? 31;
  return {
    name: nameOf(m),
    species: m.species,
    item: m.item ?? '',
    ability: m.ability ?? '',
    moves: m.moves,
    nature: m.nature ?? 'Serious',
    evs,
    ivs,
    level: 50,
    gender: m.gender ?? '',
    teraType: m.teraType,
  };
}

const WEATHER: Record<string, Weather> = {
  raindance: 'Rain',
  sunnyday: 'Sun',
  sandstorm: 'Sand',
  snowscape: 'Snow',
  snow: 'Snow',
  desolateland: 'Harsh Sunshine',
  primordialsea: 'Heavy Rain',
  deltastream: 'Strong Winds',
};
const TERRAIN: Record<string, Terrain> = {
  electricterrain: 'Electric',
  grassyterrain: 'Grassy',
  psychicterrain: 'Psychic',
  mistyterrain: 'Misty',
};
const TARGETED = new Set(['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf']);

export class ShowdownBattle {
  readonly battle: PSBattle;
  /** The engine's model of the board, synced from Showdown after every step. */
  state: BattleState;
  /** Pivot replacements the engine planned with its last moves (side, slot) -> team index. */
  private plannedPivots = new Map<string, number>();

  private constructor(battle: PSBattle, state: BattleState) {
    this.battle = battle;
    this.state = state;
  }

  /** A new battle. `teams` are the Pokémon each side brought, leads first (complete sets, see completeTeam). */
  static create(teams: [TeamMember[], TeamMember[]], system: StatSystem, seed: number): ShowdownBattle {
    const formatid = system === 'sp' ? 'gen9championsdoublescustomgame' : 'gen9doublescustomgame';
    const battle = new Battle({ formatid, seed: ShowdownBattle.seed(seed) as never });
    battle.setPlayer('p1', { name: 'A', team: teams[0].map((m) => toShowdownSet(m, system)) as never });
    battle.setPlayer('p2', { name: 'B', team: teams[1].map((m) => toShowdownSet(m, system)) as never });
    const state = buildBoard(
      teams[0],
      teams[1],
      {
        me: { active: [nameOf(teams[0][0]), nameOf(teams[0][1])], bench: teams[0].slice(2).map(nameOf) },
        opp: { active: [nameOf(teams[1][0]), nameOf(teams[1][1])], bench: teams[1].slice(2).map(nameOf) },
        applyLeadAbilities: false,
      },
      { statSystem: system },
    ).state;
    const game = new ShowdownBattle(battle, state);
    // Team preview: keep the order given (leads first).
    if (game.side(0).requestState === 'teampreview') {
      battle.choose('p1', `team ${teams[0].map((_, i) => i + 1).join('')}`);
      battle.choose('p2', `team ${teams[1].map((_, i) => i + 1).join('')}`);
    }
    game.sync();
    return game;
  }

  private static seed(n: number): string {
    const s = n >>> 0;
    return [s & 0xffff, (s >>> 16) & 0xffff, 0x1234, 0x5678].join(',');
  }

  /** A saved copy of the battle (see restore). */
  snapshot(): string {
    return JSON.stringify(this.battle.toJSON());
  }

  /**
   * An independent copy from a snapshot, with a fresh random seed: a search must not know the
   * real battle's upcoming random numbers.
   */
  static restore(snapshot: string, state: BattleState, seed: number): ShowdownBattle {
    const battle = Battle.fromJSON(snapshot) as PSBattle;
    battle.prng = new PRNG(ShowdownBattle.seed(seed) as never);
    return new ShowdownBattle(battle, cloneState(state));
  }

  private side(side: SideID): PSSide {
    return this.battle.sides[side];
  }

  get ended(): boolean {
    return this.battle.ended;
  }

  /** 0 or 1, or undefined for a tie / unfinished game. */
  get winner(): SideID | undefined {
    if (!this.battle.ended) return undefined;
    if (this.battle.winner === 'A') return 0;
    if (this.battle.winner === 'B') return 1;
    return undefined;
  }

  /** What Showdown is waiting for from a side: 'move', 'switch', 'teampreview' or '' (nothing). */
  request(side: SideID): string {
    return this.side(side).requestState ?? '';
  }

  /** Which slots must switch, and whether that slot's Pokémon fainted (a replacement) or is pivoting. */
  forcedSwitches(side: SideID): { slot: SlotID; fainted: boolean }[] {
    const req = this.side(side).activeRequest;
    if (!req?.forceSwitch) return [];
    return (req.forceSwitch as boolean[])
      .map((f, slot) => ({ f, slot: slot as SlotID, p: this.side(side).active[slot] as PSPokemon }))
      .filter((x) => x.f)
      .map((x) => ({ slot: x.slot, fainted: !x.p || x.p.fainted }));
  }

  private teamIndex(side: SideID, p: PSPokemon): number {
    // Model ids are "p1:<name>" with the name the set started with (Mega Evolution changes the species).
    return this.state.sides[side].team.findIndex((q) => q.id.split(':').slice(1).join(':') === p.set.name);
  }

  private psPosition(side: SideID, teamIndex: number): number {
    const want = this.state.sides[side].team[teamIndex];
    const name = want.id.split(':').slice(1).join(':');
    const pos = this.side(side).pokemon.findIndex((p: PSPokemon) => p.set.name === name);
    return pos + 1;
  }

  /** Copy Showdown's board into the engine's model. */
  sync() {
    const s = this.state;
    s.turn = Math.max(1, this.battle.turn);
    for (const side of [0, 1] as SideID[]) {
      const ps = this.side(side);
      const sd = s.sides[side];
      for (const p of ps.pokemon as PSPokemon[]) {
        const i = this.teamIndex(side, p);
        if (i < 0) continue;
        this.syncPokemon(sd.team[i], p);
      }
      sd.active = ([0, 1] as SlotID[]).map((slot) => {
        const p = ps.active[slot] as PSPokemon;
        if (!p || p.fainted || p.hp <= 0) return null;
        const i = this.teamIndex(side, p);
        return i < 0 ? null : i;
      }) as [number | null, number | null];
      const cond = (id: string) => ps.sideConditions[id]?.duration ?? 0;
      sd.tailwind = cond('tailwind');
      sd.reflect = cond('reflect');
      sd.lightScreen = cond('lightscreen');
      sd.auroraVeil = cond('auroraveil');
    }
    const f = this.battle.field;
    s.field.weather = WEATHER[f.weather];
    s.field.weatherTurns = s.field.weather ? (f.weatherState.duration ?? undefined) : undefined;
    s.field.terrain = TERRAIN[f.terrain];
    s.field.terrainTurns = s.field.terrain ? (f.terrainState.duration ?? undefined) : undefined;
    s.field.trickRoom = f.pseudoWeather.trickroom?.duration ?? 0;
  }

  private syncPokemon(p: BattlePokemon, ps: PSPokemon) {
    if (ps.species.isMega && !p.megaEvolved && megaForme(p.set)) megaEvolve(p);
    const down = ps.fainted || ps.hp <= 0;
    p.alive = down ? 0 : 1;
    p.hp = down ? 0 : (ps.hp / ps.maxhp) * p.stats.hp;
    p.status = (ps.status || undefined) as Status | undefined;
    const st = ps.statusState ?? {};
    p.sleepTurns = p.status === 'slp' ? Math.max(0, (st.startTime ?? 0) - (st.time ?? 0)) : p.status === 'frz' ? p.sleepTurns : 0;
    p.toxicCounter = p.status === 'tox' ? (st.stage ?? 0) : 0;
    p.boosts = {};
    for (const [k, v] of Object.entries(ps.boosts as Record<string, number>)) if (v) (p.boosts as Record<string, number>)[k] = v;
    if (!ps.item && p.set.item) loseItem(p);
    p.freshlyIn = ps.isActive && ps.activeMoveActions === 0;
    p.protectedLastTurn = !!ps.volatiles.stall;
    p.taunt = ps.volatiles.taunt ? (ps.volatiles.taunt.duration ?? 1) : 0;
    const lock = ps.volatiles.choicelock?.move;
    p.lockedMove = lock ? dex.moves.get(lock).name : undefined;
    const charge = ps.volatiles.twoturnmove?.move;
    p.charging = charge ? { move: dex.moves.get(charge).name } : undefined;
    p.terastallized = !!ps.terastallized;
  }

  /** Showdown choice text for one slot. */
  private slotChoice(side: SideID, slot: SlotID, a: Action, req: PSPokemon): string {
    if (!req) return 'pass';
    if (a.kind === 'switch') {
      const pos = this.psPosition(side, a.to);
      return pos > 0 ? `switch ${pos}` : 'default';
    }
    if (a.kind === 'pass') return 'default';
    const moves = req.moves as { id: string; disabled?: boolean; target?: string }[];
    let idx = moves.findIndex((m) => m.id === toID(a.move) && !m.disabled);
    if (idx < 0) idx = moves.findIndex((m) => !m.disabled);
    if (idx < 0) return 'default';
    const m = moves[idx];
    const target = m.target ?? PSDex.moves.get(m.id).target;
    let text = `move ${idx + 1}`;
    if (TARGETED.has(target) && moves.length > 1 && !req.trapped) {
      const t = a.target;
      if (t) text += ` ${t.side === side ? -(t.slot + 1) : t.slot + 1}`;
      else text += target === 'adjacentAlly' ? ` ${-(2 - slot)}` : ' 1';
    } else if (TARGETED.has(target)) {
      const t = a.target;
      if (t) text += ` ${t.side === side ? -(t.slot + 1) : t.slot + 1}`;
    }
    if (a.mega && req.canMegaEvo) text += ' mega';
    if (a.tera && req.canTerastallize) text += ' terastallize';
    if (a.switchTo !== undefined) this.plannedPivots.set(`${side}:${slot}`, a.switchTo);
    return text;
  }

  /** Send a side's moves for this turn (falls back to Showdown's default if it refuses them). */
  chooseMoves(side: SideID, action: JointAction) {
    const req = this.side(side).activeRequest;
    const parts = ([0, 1] as SlotID[]).map((slot) => {
      const r = req?.active?.[slot];
      const p = this.side(side).active[slot] as PSPokemon;
      if (!r || !p || p.fainted) return 'pass';
      return this.slotChoice(side, slot, action[slot], r);
    });
    // Two Pokémon cannot switch to the same one, nor both Mega Evolve.
    if (parts[0].startsWith('switch') && parts[0] === parts[1]) parts[1] = 'default';
    if (parts[0].includes(' mega') && parts[1].includes(' mega')) parts[1] = parts[1].replace(' mega', '');
    if (!this.battle.choose(this.side(side).id, parts.join(', '))) this.battle.choose(this.side(side).id, 'default');
  }

  /**
   * Answer a switch request: `pick` gives the team indexes for the fainted slots (in slot order);
   * pivot slots use the replacement planned with the move, or the healthiest bench Pokémon.
   */
  chooseSwitches(side: SideID, pick: (slots: SlotID[]) => number[]) {
    const forced = this.forcedSwitches(side);
    const faintedSlots = forced.filter((f) => f.fainted).map((f) => f.slot);
    const replacements = faintedSlots.length ? pick(faintedSlots) : [];
    const used = new Set<number>();
    const bench = this.benchIndexes(side);
    const healthiest = () =>
      [...bench].filter((i) => !used.has(i)).sort((a, b) => this.hpFrac(side, b) - this.hpFrac(side, a))[0];
    const parts = ([0, 1] as SlotID[]).map((slot) => {
      const f = forced.find((x) => x.slot === slot);
      if (!f) return 'pass';
      let idx: number | undefined;
      if (f.fainted) idx = replacements[faintedSlots.indexOf(slot)];
      else idx = this.plannedPivots.get(`${side}:${slot}`);
      if (idx === undefined || used.has(idx) || !bench.includes(idx)) idx = healthiest();
      if (idx === undefined) return 'pass';
      used.add(idx);
      return `switch ${this.psPosition(side, idx)}`;
    });
    if (!this.battle.choose(this.side(side).id, parts.join(', '))) this.battle.choose(this.side(side).id, 'default');
  }

  private hpFrac(side: SideID, i: number) {
    const p = this.state.sides[side].team[i];
    return p.hp / p.stats.hp;
  }

  private benchIndexes(side: SideID): number[] {
    const sd = this.state.sides[side];
    const onField = new Set((this.side(side).active as PSPokemon[]).filter(Boolean).map((p) => this.teamIndex(side, p)));
    return sd.team.map((_, i) => i).filter((i) => sd.team[i].alive > 0 && !onField.has(i));
  }

  /** Called after both sides chose: clear planned pivots and refresh the model. */
  afterStep() {
    if (this.request(0) === 'move' || this.request(1) === 'move') this.plannedPivots.clear();
    this.sync();
  }

  /** The battle log lines Showdown produced so far (protocol format). */
  log(): string[] {
    return this.battle.log;
  }
}
