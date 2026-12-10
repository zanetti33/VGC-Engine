import { dex, megaForme, moveData, moveInfo } from '../data.js';
import { activePokemon, benchOf, isCommanding, isTrapped, typesOf, type BattlePokemon, type BattleState, type SideID, type SlotID } from './state.js';

export interface SlotRef {
  side: SideID;
  slot: SlotID;
}

export type Action =
  | {
      kind: 'move';
      move: string;
      target?: SlotRef;
      tera?: boolean;
      mega?: boolean;
      /** For pivot moves (U-turn, Parting Shot...): the bench Pokémon to bring in. */
      switchTo?: number;
    }
  | { kind: 'switch'; to: number }
  | { kind: 'pass' };

export type JointAction = [Action, Action];

export interface EnumerateOptions {
  switches?: boolean;
  /** Also offer every move with Terastallization (once per battle per side). */
  tera?: boolean;
  teraUsed?: boolean;
  /** Offer Mega Evolution for Pokémon holding their Mega Stone (once per battle per side). */
  mega?: boolean;
  megaUsed?: boolean;
}

/** Shadow Tag traps opposing Pokémon, except Ghosts, other Shadow Tag users and (Champions) Run Away. */
function shadowTagged(state: BattleState, side: SideID, me: BattlePokemon): boolean {
  if (typesOf(me).includes('Ghost') || me.set.ability === 'Shadow Tag' || me.set.ability === 'Run Away') return false;
  const foe = (1 - side) as SideID;
  return ([0, 1] as SlotID[]).some((sl) => activePokemon(state, foe, sl)?.set.ability === 'Shadow Tag');
}

export function slotActions(state: BattleState, side: SideID, slot: SlotID, opts: EnumerateOptions = {}): Action[] {
  const me = activePokemon(state, side, slot);
  if (!me) return [{ kind: 'pass' }];
  // Commander: a Tatsugiri inside Dondozo cannot act.
  if (isCommanding(state, me)) return [{ kind: 'pass' }];
  const trapped = isTrapped(state, me);
  const noSwitch = trapped || shadowTagged(state, side, me);
  const targetable = (sd: SideID, sl: SlotID) => {
    const t = activePokemon(state, sd, sl);
    return !!t && !isCommanding(state, t);
  };
  const foe = (1 - side) as SideID;
  const ally = activePokemon(state, side, (1 - slot) as SlotID);
  const out: Action[] = [];
  const bench = benchOf(state, side);
  // A charging two-turn move must be released this turn.
  if (me.charging) return [{ kind: 'move', move: me.charging.move, target: me.charging.target }];
  for (const name of me.set.moves) {
    const info = moveInfo(name);
    const data = moveData(name);
    if (me.lockedMove && me.set.item?.startsWith('Choice') && info.name !== me.lockedMove) continue;
    if (info.category === 'Status' && (me.taunt > 0 || me.set.item === 'Assault Vest')) continue;
    if ((data.id === 'fakeout' || data.id === 'firstimpression') && !me.freshlyIn) continue;
    let base: Action[] = [];
    if (info.target === 'single-foe') {
      for (const s of [0, 1] as SlotID[]) {
        if (targetable(foe, s)) base.push({ kind: 'move', move: info.name, target: { side: foe, slot: s } });
      }
    } else if (info.target === 'single-ally') {
      if (ally && targetable(side, (1 - slot) as SlotID)) base.push({ kind: 'move', move: info.name, target: { side, slot: (1 - slot) as SlotID } });
    } else {
      base.push({ kind: 'move', move: info.name });
    }
    if (data.selfSwitch && bench.length > 0 && !trapped) {
      base = base.flatMap((a) => bench.map((to) => ({ ...a, switchTo: to }) as Action));
    }
    out.push(...base);
    if (opts.tera && !opts.teraUsed && me.set.teraType && !me.terastallized && info.category !== 'Status') {
      out.push(...base.map((a) => ({ ...a, tera: true }) as Action));
    }
    const sideMegaUsed = opts.megaUsed || state.sides[side].team.some((p) => p.megaEvolved);
    if (opts.mega && !sideMegaUsed && !me.megaEvolved && megaForme(me.set)) {
      out.push(...base.map((a) => ({ ...a, mega: true }) as Action));
    }
  }
  if (opts.switches && !noSwitch) for (const to of bench) out.push({ kind: 'switch', to });
  if (out.length === 0) out.push({ kind: 'pass' });
  return out;
}

export function jointActions(state: BattleState, side: SideID, opts: EnumerateOptions = {}): JointAction[] {
  const a = slotActions(state, side, 0, opts);
  const b = slotActions(state, side, 1, opts);
  const out: JointAction[] = [];
  for (const x of a)
    for (const y of b) {
      const inX = x.kind === 'switch' ? x.to : x.kind === 'move' ? x.switchTo : undefined;
      const inY = y.kind === 'switch' ? y.to : y.kind === 'move' ? y.switchTo : undefined;
      if (inX !== undefined && inX === inY) continue;
      // Only one Pokémon can Terastallize.
      if (x.kind === 'move' && y.kind === 'move' && x.tera && y.tera) continue;
      // Only one Mega Evolution per side.
      if (x.kind === 'move' && y.kind === 'move' && x.mega && y.mega) continue;
      out.push([x, y]);
    }
  if (out.length === 0) {
    // Every pair clashes (e.g. both Pokémon locked into U-turn with one Pokémon on the bench):
    // the second one's pivot then brings nobody in.
    const y = b[0].kind === 'move' ? { ...b[0], switchTo: undefined, mega: undefined, tera: undefined } : ({ kind: 'pass' } as Action);
    out.push([a[0], y]);
  }
  return out;
}

export function describeAction(state: BattleState, side: SideID, slot: SlotID, a: Action): string {
  const me = activePokemon(state, side, slot);
  const who = me ? me.set.nickname ?? me.set.species : `slot ${slot + 1}`;
  if (a.kind === 'pass') return me && isCommanding(state, me) ? `${who}: (inside Dondozo, Commander)` : `${who}: (nothing)`;
  if (a.kind === 'switch') {
    const p = state.sides[side].team[a.to];
    return `${who}: switch to ${p.set.nickname ?? p.set.species}`;
  }
  let target = '';
  if (a.target) {
    const t = activePokemon(state, a.target.side, a.target.slot);
    const name = t ? t.set.nickname ?? t.set.species : `slot ${a.target.slot + 1}`;
    target = a.target.side === side ? ` → ally ${name}` : ` → ${name}`;
  }
  let pivot = '';
  if (a.switchTo !== undefined) {
    const p = state.sides[side].team[a.switchTo];
    pivot = ` (then ${p.set.nickname ?? p.set.species})`;
  }
  return `${who}: ${a.mega ? 'Mega + ' : ''}${a.tera ? 'Tera + ' : ''}${a.move}${target}${pivot}`;
}
