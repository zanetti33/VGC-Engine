/**
 * A game against the engine: the person plays side 0 (their full team), the engine plays side 1
 * (the open team sheet) with its own recommendations. No I/O here, so the web server (and tests)
 * just call these methods.
 *
 * Phases: preview (pick 4 and the 2 leads) → turn (pick one action per active Pokémon) →
 * replace (after a knockout, pick who comes in) → over.
 */
import { describeAction, slotActions, type Action, type JointAction } from '../battle/actions.js';
import { applyReplacements, emptySlots, needsReplacement } from '../battle/replace.js';
import { buildBoard, type BuiltBoard } from '../battle/setup.js';
import { activePokemon, benchOf, cloneState, displayName, isCommanding, isUp, typesOf, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { effectiveSpeed, resolveTurn, type PivotChooser } from '../battle/turn.js';
import { dex, moveInfo } from '../data.js';
import { applyStatSystem, type StatSystem } from '../format.js';
import { parseTeamRaw } from '../parse/index.js';
import { latestRegulation, setActiveRegulation, type Regulation } from '../regulation/index.js';
import { recommendPreview, type PreviewRecommendation } from '../search/preview.js';
import { recommend, recommendReplacement, type Recommendation } from '../search/recommend.js';
import { inferSpreads } from '../infer/spreads.js';
import { recommendPivot, type PivotOption } from '../search/pivot.js';
import type { Spread } from '../types.js';
import type { TeamMember } from '../types.js';

export type Phase = 'preview' | 'turn' | 'pivot' | 'replace' | 'over';

export interface GameSettings {
  /** Turns the engine looks ahead when choosing its moves (default 2). */
  depth: number;
  /**
   * How the engine picks among its equilibrium plays: 'mix' samples from the mixed strategy
   * (less predictable), 'best' always plays the most likely one.
   */
  botStyle: 'mix' | 'best';
  /**
   * Roll every chance like a real game (damage rolls, accuracy, crits, secondary effects, flinch,
   * paralysis, sleep, Speed ties). Off: turns are resolved in expectation, like the search does.
   */
  random: boolean;
}

export interface TurnRecord {
  turn: number;
  mine: string[];
  theirs: string[];
  log: string[];
  /** Replacements made at the end of this turn. */
  replacements?: string[];
}

export interface SlotOption {
  /** Index to send back to choose this option. */
  id: number;
  label: string;
  kind: 'move' | 'switch' | 'pass';
  move?: string;
  type?: string;
  category?: string;
  basePower?: number;
  targetName?: string;
  tera?: boolean;
  mega?: boolean;
}

/** The engine's advice on who to send in after a knockout (team indexes in slot order). */
export interface ReplaceHint {
  value: number;
  plays: { choice: number[]; text: string; probability: number; expected: number; worstCase: number }[];
}

/** Random source, injectable for tests. */
export type Rng = () => number;

const nameOf = (m: TeamMember) => m.nickname ?? m.species;

function sample<T extends { probability: number }>(items: T[], rng: Rng): T {
  const total = items.reduce((a, b) => a + b.probability, 0);
  if (total <= 0) return items[0];
  let r = rng() * total;
  for (const it of items) {
    r -= it.probability;
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

/** Thrown inside a turn when the player's pivot move needs a replacement chosen. */
class PivotQuestion {
  constructor(
    readonly slot: SlotID,
    readonly bench: number[],
    /** The board at that moment of the turn. */
    readonly state: BattleState,
  ) {}
}

/** Turn the expected-value result into a concrete board: a Pokémon either fainted or did not. */
function settleFaints(s: BattleState) {
  for (const side of s.sides)
    for (const p of side.team) {
      if (p.alive < 0.5 || p.hp <= 0) {
        p.alive = 0;
        p.hp = 0;
      } else p.alive = 1;
    }
  for (const side of s.sides) side.active = side.active.map((i) => (i !== null && isUp(side.team[i]) ? i : null)) as [number | null, number | null];
}

interface Snapshot {
  state: BattleState;
  phase: Phase;
  history: TurnRecord[];
}

export class Game {
  /**
   * Where the regulation comes from: the latest saved Champions one for Stat Point teams (same rule
   * as the CLI's --reg auto). The browser build replaces this, since it cannot read data/ from disk.
   */
  static findRegulation: (system: StatSystem) => Regulation | undefined = (system) =>
    system === 'sp' ? latestRegulation('champions') : undefined;

  readonly myTeam: TeamMember[];
  readonly oppTeam: TeamMember[];
  readonly system: StatSystem;
  /** Regulation the game is played under (the latest Champions one for Stat Point teams). */
  readonly regulation?: Regulation;
  settings: GameSettings;
  phase: Phase = 'preview';
  state?: BattleState;
  built?: BuiltBoard;
  history: TurnRecord[] = [];
  winner?: 'me' | 'bot' | 'draw';
  oppBring?: string[];
  private rec?: Recommendation;
  private hintRec?: Recommendation;
  /**
   * Opponent spreads as the player sees them: guessed from the open team sheet only. They differ from
   * the engine's own when its sheet gives EVs / Stat Points, which the player must not learn from hints.
   */
  private playerView?: Spread[][];
  private previewHint?: PreviewRecommendation;
  private undoStack: Snapshot[] = [];
  /** A turn waiting for the player's pivot replacement. */
  private pending?: {
    mine: JointAction;
    theirs: JointAction;
    draws: number[];
    answers: number[];
    /** The engine's own pivot switch-ins this turn, in order (kept so replays are identical). */
    botAnswers: number[];
    ask?: { slot: SlotID; bench: number[]; log: string[]; name: string; state: BattleState; hint?: PivotOption[] };
  };
  private replaceHintCache?: { state: BattleState; value: ReplaceHint };
  /** The engine's replacement after a knockout, worked out ahead (see prepare()). */
  private botReplace?: number[];

  constructor(myText: string, oppText: string, settings: Partial<GameSettings> = {}, private rng: Rng = Math.random) {
    const mine = applyStatSystem(parseTeamRaw(myText));
    this.system = mine.system;
    this.myTeam = mine.team;
    this.oppTeam = applyStatSystem(parseTeamRaw(oppText), this.system).team;
    this.regulation = Game.findRegulation(this.system);
    setActiveRegulation(this.regulation);
    if (this.myTeam.length < 2 || this.oppTeam.length < 2) throw new Error('Each team needs at least 2 Pokémon');
    this.settings = { depth: 2, botStyle: 'mix', random: true, ...settings };
  }

  private get tera() {
    return this.system === 'ev';
  }

  private used(s: BattleState) {
    return {
      myTeraUsed: s.sides[0].team.some((p) => p.terastallized),
      oppTeraUsed: s.sides[1].team.some((p) => p.terastallized),
      myMegaUsed: s.sides[0].team.some((p) => p.megaEvolved),
      oppMegaUsed: s.sides[1].team.some((p) => p.megaEvolved),
    };
  }

  private options() {
    return { opponentSpreads: this.built!.opponentSpreads, switches: true, tera: this.tera, mega: true, ...this.used(this.state!) };
  }

  /** The engine's own advice for the person's team preview. */
  previewAdvice(): PreviewRecommendation {
    // Only the open sheet: the bot's EVs / Stat Points, if given, stay hidden from the player.
    const openSheet = this.oppTeam.map((m) => ({ ...m, evs: undefined, ivs: undefined, statPoints: undefined }));
    this.previewHint ??= recommendPreview(this.myTeam, openSheet, { statSystem: this.system });
    return this.previewHint;
  }

  /** Bring 4 (or fewer for small teams): `leads` are the first two, then the back. Indexes into myTeam. */
  start(bring: number[]) {
    if (this.phase !== 'preview') throw new Error('The game has already started');
    const n = Math.min(4, this.myTeam.length);
    const unique = [...new Set(bring)];
    if (unique.length !== n || unique.some((i) => !Number.isInteger(i) || i < 0 || i >= this.myTeam.length))
      throw new Error(`Pick exactly ${n} different Pokémon`);

    // The engine picks its 4 from both sheets, sampling its leads from its preview mix.
    const pv = recommendPreview(this.oppTeam, this.myTeam, { statSystem: this.system });
    const lead = this.settings.botStyle === 'best' ? pv.leads[0] : sample(pv.leads, this.rng);
    const rest = [...pv.bring, ...[...pv.matchups].sort((a, b) => b.score - a.score).map((m) => this.oppTeam.findIndex((t) => nameOf(t) === m.name))]
      .filter((i) => i >= 0 && !lead.leads.includes(i));
    const back = [...new Set(rest)].slice(0, Math.min(4, this.oppTeam.length) - 2);
    const oppBring = [...lead.leads, ...back].map((i) => nameOf(this.oppTeam[i]));
    this.oppBring = oppBring;

    const mine = unique.map((i) => nameOf(this.myTeam[i]));
    this.built = buildBoard(
      this.myTeam,
      this.oppTeam,
      {
        me: { active: [mine[0], mine[1]], bench: mine.slice(2) },
        opp: { active: [oppBring[0], oppBring[1]], bench: oppBring.slice(2) },
      },
      { statSystem: this.system },
    );
    this.state = this.built.state;
    const known = this.state.sides[1].team.some((p) => p.set.evs && Object.keys(p.set.evs).length > 0);
    this.playerView = known
      ? this.state.sides[1].team.map((p) => inferSpreads({ ...p.set, evs: undefined, ivs: undefined, statPoints: undefined }, this.system))
      : undefined;
    this.phase = 'turn';
  }

  /** Every option for one of my active slots, in the order the ids refer to. */
  private rawOptions(slot: SlotID): Action[] {
    const s = this.state!;
    const u = this.used(s);
    const all = slotActions(s, 0, slot, { switches: true, tera: this.tera, teraUsed: u.myTeraUsed, mega: true, megaUsed: u.myMegaUsed });
    // The player picks a pivot move's replacement when it takes effect (phase 'pivot'), not now.
    const seen = new Set<string>();
    return all
      .map((a) => (a.kind === 'move' && a.switchTo !== undefined ? { ...a, switchTo: undefined } : a))
      .filter((a) => {
        const key = JSON.stringify(a);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  slotOptions(slot: SlotID): SlotOption[] {
    const s = this.state!;
    return this.rawOptions(slot).map((a, id) => {
      const label = describeAction(s, 0, slot, a).replace(/^[^:]+:\s*/, '');
      if (a.kind !== 'move') return { id, label, kind: a.kind };
      const info = moveInfo(a.move);
      const data = dex.moves.get(a.move);
      const t = a.target ? activePokemon(s, a.target.side, a.target.slot) : undefined;
      return {
        id,
        label,
        kind: 'move',
        move: a.move,
        type: data.type,
        category: info.category,
        basePower: info.basePower,
        targetName: t ? (a.target!.side === 0 ? 'ally ' : '') + displayName(t) : undefined,
        tera: a.tera,
        mega: a.mega,
      };
    });
  }

  /** The engine's recommendation for the current turn (computed once, shared by the hint and the bot). */
  private recommendation(): Recommendation {
    this.rec ??= recommend(this.state!, { ...this.options(), depth: this.settings.depth });
    return this.rec;
  }

  hint() {
    if (this.phase !== 'turn') throw new Error('No turn to advise on');
    // With the engine's full spreads known, the hint is searched again with the spreads guessed from
    // the open sheet, so it does not reveal the hidden stats.
    const r = this.playerView
      ? (this.hintRec ??= recommend(this.state!, { ...this.options(), opponentSpreads: this.playerView, depth: this.settings.depth }))
      : this.recommendation();
    return { value: r.value, plays: r.plays.map((p) => ({ text: p.text, probability: p.probability, expected: p.expected, worstCase: p.worstCase })) };
  }

  /**
   * Who to send in after a knockout: the engine's advice for the player, searched like its own
   * replacements but with the bot's spreads guessed from the open sheet only.
   */
  replaceHint(): ReplaceHint {
    if (this.phase !== 'replace') throw new Error('No replacement to advise on');
    const s = this.state!;
    if (this.replaceHintCache?.state !== s) {
      const r = recommendReplacement(s, { ...this.options(), opponentSpreads: this.playerView ?? this.built!.opponentSpreads, depth: 1 });
      const plays = r.mine
        .slice(0, 5)
        .map((p) => ({ choice: p.choice, text: p.text, probability: p.probability, expected: p.expected, worstCase: p.worstCase }));
      this.replaceHintCache = { state: s, value: { value: r.value, plays } };
    }
    return this.replaceHintCache.value;
  }

  /** Who to bring in with the player's pivot move, searched from the board at that moment of the turn. */
  pivotHint(): PivotOption[] {
    const ask = this.pending?.ask;
    if (this.phase !== 'pivot' || !ask) throw new Error('No pivot replacement to advise on');
    ask.hint ??= recommendPivot(ask.state, 0, ask.slot, ask.bench, {
      ...this.options(),
      opponentSpreads: this.playerView ?? this.built!.opponentSpreads,
      depth: 1,
    });
    return ask.hint;
  }

  private snapshot() {
    this.undoStack.push({ state: cloneState(this.state!), phase: this.phase, history: [...this.history] });
    if (this.undoStack.length > 30) this.undoStack.shift();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  /**
   * Work out the engine's next decision ahead of time. It never depends on what the player picks
   * (both sides choose at the same time), so the interface calls this while the player is choosing.
   */
  prepare() {
    if (this.phase === 'turn') this.recommendation();
    if (this.phase === 'replace') this.botReplacement();
  }

  /** The engine's replacement after a knockout ([] when it has nothing to replace). */
  private botReplacement(): number[] {
    const s = this.state!;
    if (!needsReplacement(s, 1)) return [];
    if (!this.botReplace) {
      const r = recommendReplacement(s, { ...this.options(), depth: 1 });
      this.botReplace = (this.settings.botStyle === 'best' ? r.opponent[0] : sample(r.opponent, this.rng)).choice;
    }
    return this.botReplace;
  }

  undo() {
    const snap = this.undoStack.pop();
    if (!snap) throw new Error('Nothing to undo');
    this.state = snap.state;
    this.phase = snap.phase;
    this.history = snap.history;
    this.winner = undefined;
    this.rec = undefined;
    this.hintRec = undefined;
    this.pending = undefined;
    this.botReplace = undefined;
  }

  /**
   * Play a turn: one option id per active slot (use 0 for an empty slot). Returns undefined when the
   * turn stopped for the player's pivot replacement (phase 'pivot', see choosePivot).
   */
  playTurn(choice: [number, number]): TurnRecord | undefined {
    if (this.phase !== 'turn') throw new Error('It is not time to choose moves');
    const s = this.state!;
    const mine = ([0, 1] as SlotID[]).map((slot) => {
      const opts = this.rawOptions(slot);
      const a = opts[choice[slot]];
      if (!a) throw new Error(`Invalid choice for slot ${slot + 1}`);
      return a;
    }) as JointAction;
    const into = (a: Action) => (a.kind === 'switch' ? a.to : a.kind === 'move' ? a.switchTo : undefined);
    if (into(mine[0]) !== undefined && into(mine[0]) === into(mine[1])) throw new Error('Both Pokémon cannot switch to the same one');
    if (mine[0].kind === 'move' && mine[1].kind === 'move' && mine[0].tera && mine[1].tera) throw new Error('Only one Pokémon can Terastallize');
    if (mine[0].kind === 'move' && mine[1].kind === 'move' && mine[0].mega && mine[1].mega) throw new Error('Only one Mega Evolution per battle');

    const rec = this.recommendation();
    const pick = this.settings.botStyle === 'best' ? rec.opponent[0] : sample(rec.opponent, this.rng);
    this.snapshot();
    // Pivot switch-ins are decided when the move takes effect, by both players.
    const theirs = pick.action.map((a) => (a.kind === 'move' && a.switchTo !== undefined ? { ...a, switchTo: undefined } : a)) as JointAction;
    this.pending = { mine, theirs, draws: [], answers: [], botAnswers: [] };
    return this.resolvePending();
  }

  /** The player's replacement for their pivot move (Parting Shot, U-turn...), mid-turn. */
  choosePivot(index: number): TurnRecord | undefined {
    if (this.phase !== 'pivot' || !this.pending?.ask) throw new Error('No pivot replacement to choose');
    if (!this.pending.ask.bench.includes(index)) throw new Error('Pick a Pokémon from the bench');
    this.pending.answers.push(index);
    return this.resolvePending();
  }

  /**
   * Resolve the pending turn. When the player's pivot move takes effect, the turn stops (phase
   * 'pivot') and asks who comes in; once answered, the turn is replayed from the start with the same
   * random draws and the answers given so far, so everything before that point happens identically.
   */
  private resolvePending(): TurnRecord | undefined {
    const pend = this.pending!;
    const s = this.state!;
    let i = 0;
    const rng = () => {
      if (i < pend.draws.length) return pend.draws[i++];
      const x = this.rng();
      pend.draws.push(x);
      i++;
      return x;
    };
    let asked = 0;
    const log: string[] = [];
    let botAsked = 0;
    const choosePivot: PivotChooser = (st, side, slot, bench) => {
      if (side === 1) {
        // The engine decides its own switch-in when the move takes effect, with a search from the
        // board at that moment (kept for replays of the same turn).
        if (botAsked < pend.botAnswers.length) return pend.botAnswers[botAsked++];
        const best = recommendPivot(st, 1, slot, bench, { ...this.options(), depth: 1 })[0].to;
        pend.botAnswers.push(best);
        botAsked++;
        return best;
      }
      if (asked < pend.answers.length) return pend.answers[asked++];
      throw new PivotQuestion(slot, bench, cloneState(st));
    };
    let next: BattleState;
    try {
      next = resolveTurn(s, [pend.mine, pend.theirs], { replace: 'none', log, rng: this.settings.random ? rng : undefined, choosePivot });
    } catch (e) {
      if (!(e instanceof PivotQuestion)) throw e;
      const who = activePokemon(s, 0, e.slot);
      pend.ask = { slot: e.slot, bench: e.bench, log, name: who ? nameOf(who.set) : '', state: e.state };
      this.phase = 'pivot';
      return undefined;
    }
    const record: TurnRecord = {
      turn: s.turn,
      mine: ([0, 1] as SlotID[]).filter((slot) => activePokemon(s, 0, slot)).map((slot) => describeAction(s, 0, slot, pend.mine[slot])),
      theirs: ([0, 1] as SlotID[]).filter((slot) => activePokemon(s, 1, slot)).map((slot) => describeAction(s, 1, slot, pend.theirs[slot])),
      log,
    };
    settleFaints(next);
    this.state = next;
    this.pending = undefined;
    this.rec = undefined;
    this.hintRec = undefined;
    this.botReplace = undefined;
    this.history.push(record);
    this.advance();
    return record;
  }

  /** After a knockout: the team indexes (into the battle team) to send in, in slot order. */
  replace(choice: number[]) {
    if (this.phase !== 'replace') throw new Error('No replacement needed');
    const s = this.state!;
    const slots = emptySlots(s, 0);
    const bench = benchOf(s, 0);
    const need = Math.min(slots.length, bench.length);
    const unique = [...new Set(choice)];
    if (unique.length !== need || unique.some((i) => !bench.includes(i))) throw new Error(`Pick ${need} Pokémon from the bench`);

    this.snapshot();
    const theirs = this.botReplacement();
    this.botReplace = undefined;
    const next = cloneState(s);
    applyReplacements(next, [unique, theirs], (side, idx) => effectiveSpeed(next, side, next.sides[side].team[idx]));
    const names = (side: SideID, c: number[]) => c.map((i) => displayName(next.sides[side].team[i]));
    const last = this.history[this.history.length - 1];
    const text = [
      ...(unique.length ? [`You send in ${names(0, unique).join(' + ')}`] : []),
      ...(theirs.length ? [`Opponent sends in ${names(1, theirs).join(' + ')}`] : []),
    ];
    if (last) {
      // Copy so the undo snapshot keeps the record as it was.
      this.history[this.history.length - 1] = { ...last, replacements: [...(last.replacements ?? []), ...text] };
    }
    this.state = next;
    this.rec = undefined;
    this.hintRec = undefined;
    this.advance();
  }

  /** Decide what comes next after the board changed. */
  private advance() {
    const s = this.state!;
    const alive = [0, 1].map((side) => s.sides[side].team.some(isUp));
    if (!alive[0] || !alive[1]) {
      this.phase = 'over';
      this.winner = alive[0] ? 'me' : alive[1] ? 'bot' : 'draw';
      return;
    }
    if (needsReplacement(s, 0)) {
      this.phase = 'replace';
      return;
    }
    if (needsReplacement(s, 1)) {
      // Only the engine has to replace: it does so at once.
      const theirs = this.botReplacement();
      this.botReplace = undefined;
      applyReplacements(s, [[], theirs], (side, idx) => effectiveSpeed(s, side, s.sides[side].team[idx]));
      const last = this.history[this.history.length - 1];
      const text = `Opponent sends in ${theirs.map((i) => displayName(s.sides[1].team[i])).join(' + ')}`;
      if (last) this.history[this.history.length - 1] = { ...last, replacements: [...(last.replacements ?? []), text] };
    }
    this.phase = 'turn';
  }

  /** Everything the interface needs to draw the board. The engine's hidden spreads are not shown. */
  view() {
    const sheet = (team: TeamMember[], showSpread: boolean) =>
      team.map((m, i) => ({
        index: i,
        name: nameOf(m),
        species: m.species,
        types: [...dex.species.get(m.species).types],
        item: m.item,
        ability: m.ability,
        nature: m.nature,
        teraType: m.teraType,
        moves: m.moves,
        spread: showSpread ? m.statPoints ?? m.evs : undefined,
      }));
    const base = {
      phase: this.phase,
      system: this.system,
      regulation: this.regulation?.name,
      settings: this.settings,
      myTeam: sheet(this.myTeam, true),
      oppTeam: sheet(this.oppTeam, false),
      history: this.history,
      winner: this.winner,
      canUndo: this.canUndo(),
    };
    if (!this.state) return base;
    const s = this.state;
    const side = (sd: SideID) => {
      const st = s.sides[sd];
      return {
        tailwind: st.tailwind,
        reflect: st.reflect,
        lightScreen: st.lightScreen,
        auroraVeil: st.auroraVeil,
        toxicSpikes: st.toxicSpikes ?? 0,
        active: st.active,
        team: st.team.map((p, i) => {
          // The engine's Zoroark shows up as the Pokémon its Illusion copies until it is hit.
          const shown = sd === 1 && p.illusion ? st.team[p.illusion.index] : p;
          return {
          index: i,
          name: displayName(shown),
          species: shown.set.species,
          types: typesOf(shown),
          item: shown.set.item,
          ability: shown.set.ability,
          moves: shown.set.moves,
          disabled: p.disabled?.move,
          hp: Math.round(p.hp),
          maxHp: p.stats.hp,
          hpPct: Math.round((1000 * p.hp) / p.stats.hp) / 10,
          fainted: !isUp(p),
          status: p.status,
          boosts: p.boosts,
          terastallized: p.terastallized,
          teraType: p.set.teraType,
          megaEvolved: p.megaEvolved,
          lockedMove: p.lockedMove,
          charging: p.charging?.move,
          taunt: p.taunt,
          commanding: isCommanding(s, p),
          // Only my own stats are known; the engine's are hidden like on an open team sheet.
          stats: sd === 0 ? p.stats : undefined,
          speed: sd === 0 ? Math.round(effectiveSpeed(s, sd, p)) : undefined,
          };
        }),
      };
    };
    const extra: Record<string, unknown> = {};
    if (this.phase === 'turn') extra.options = ([0, 1] as SlotID[]).map((slot) => (activePokemon(s, 0, slot) ? this.slotOptions(slot) : []));
    if (this.phase === 'pivot' && this.pending?.ask) {
      const a = this.pending.ask;
      extra.pivot = { slot: a.slot, name: a.name, bench: a.bench, log: a.log };
    }
    if (this.phase === 'replace') {
      extra.replace = { slots: emptySlots(s, 0), count: Math.min(emptySlots(s, 0).length, benchOf(s, 0).length), bench: benchOf(s, 0) };
    }
    return {
      ...base,
      turn: s.turn,
      field: s.field,
      sides: [side(0), side(1)],
      ...extra,
    };
  }
}
