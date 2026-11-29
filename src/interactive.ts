import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Action, JointAction } from './battle/actions.js';
import { onSwitchIn } from './battle/abilities.js';
import { emptySlots, needsReplacement } from './battle/replace.js';
import type { BoardInput, BuiltBoard, SideStateInput } from './battle/setup.js';
import {
  activePokemon,
  cloneState,
  isUp,
  type BattlePokemon,
  type BattleState,
  type SideID,
  type SlotID,
  type Status,
  type Terrain,
  type Weather,
} from './battle/state.js';
import { effectiveSpeed, resolveTurn } from './battle/turn.js';
import { dex, megaForme, moveInfo } from './data.js';
import type { StatSystem } from './format.js';
import { printRecommendation, printReplacement } from './report.js';
import { recommend, recommendReplacement, type RecommendOptions } from './search/recommend.js';
import type { BoostID } from './types.js';

const id = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export const INTERACTIVE_HELP = `Commands (names can be species or nicknames; prefix with "my" or "opp" if both teams have it):
  rec                                   recommend this turn's moves (or who to send in)
  turn <a1> ; <a2> / <o1> ; <o2>        apply a turn: my slot 1 and 2, then opponent slot 1 and 2
        actions: "Moonblast Chi-Yu", "Protect", "Fake Out 2", "tera Heat Wave", "mega Heat Wave",
                 "U-turn Chi-Yu > Rillaboom", "switch Rillaboom", "-" for nothing
  hp <name> <percent>                   set the real HP after a turn
  faint <name>                          mark as fainted
  send <name> [1|2]                     put a bench Pokémon in an empty slot (or in slot 1/2)
  status <name> <brn|par|psn|tox|slp|frz|none>
  boost <name> <stat> <+n|-n> [...]     e.g. "boost Chi-Yu spa -1 spe +1"; "boost Chi-Yu clear"
  item <name> none                      item used up or knocked off
  weather <rain|sun|sand|snow|none> [turns]    terrain <electric|grassy|psychic|misty|none> [turns]
  trickroom <turns>   tailwind <my|opp> <turns>   screen <my|opp> <reflect|lightscreen|veil> <turns>
  set depth <n> | set width <n> | set switches on|off | set tera on|off
  show | undo | save <file.json> | help | quit`;

export interface SessionSettings {
  depth: number;
  width: number;
  switches: boolean;
  tera: boolean;
  mega: boolean;
}

/** Turn-by-turn session: keeps the board, applies what happened, and answers "what now?". */
export class Session {
  state: BattleState;
  private history: BattleState[] = [];
  constructor(
    private built: BuiltBoard,
    private system: StatSystem,
    public settings: SessionSettings,
    private out: (line: string) => void = (l) => console.log(l),
  ) {
    this.state = built.state;
  }

  private teamOf(side: SideID) {
    return this.state.sides[side].team;
  }

  /** Find a Pokémon by name: "Chi-Yu", "opp Chi-Yu", "my Incineroar". */
  find(text: string): { side: SideID; index: number; p: BattlePokemon } {
    let t = text.trim();
    let sides: SideID[] = [0, 1];
    const m = t.match(/^(my|me|mine|opp|their|foe)\s+(.*)$/i);
    if (m) {
      sides = /^(my|me|mine)$/i.test(m[1]) ? [0] : [1];
      t = m[2];
    }
    const want = id(t);
    const hits: { side: SideID; index: number; p: BattlePokemon }[] = [];
    for (const side of sides)
      this.teamOf(side).forEach((p, index) => {
        const names = [p.set.species, p.set.nickname ?? '', dex.species.get(p.set.species).baseSpecies].map(id);
        if (names.includes(want) || (want.length >= 3 && names.some((n) => n.startsWith(want)))) hits.push({ side, index, p });
      });
    if (hits.length === 0) throw new Error(`No Pokémon called "${text}"`);
    if (hits.length > 1) throw new Error(`"${text}" is on both teams: write "my ${t}" or "opp ${t}"`);
    return hits[0];
  }

  private slotOf(side: SideID, index: number): SlotID | undefined {
    const slot = this.state.sides[side].active.indexOf(index);
    return slot === 0 || slot === 1 ? (slot as SlotID) : undefined;
  }

  /** Parse one slot's action text. */
  parseAction(side: SideID, slot: SlotID, text: string): Action {
    const t = text.trim();
    const me = activePokemon(this.state, side, slot);
    if (!me || t === '' || t === '-' || /^pass$/i.test(t)) return { kind: 'pass' };
    const sw = t.match(/^switch\s+(.+)$/i);
    if (sw) {
      const target = this.find(`${side === 0 ? 'my' : 'opp'} ${sw[1]}`);
      return { kind: 'switch', to: target.index };
    }
    let rest = t;
    let tera = false;
    let mega = false;
    for (;;) {
      const f = rest.match(/^(tera|mega)\s+(.*)$/i);
      if (!f) break;
      if (/tera/i.test(f[1])) tera = true;
      else mega = true;
      rest = f[2];
    }
    let switchTo: number | undefined;
    const pivot = rest.match(/^(.*?)\s*>\s*(.+)$/);
    if (pivot) {
      rest = pivot[1];
      switchTo = this.find(`${side === 0 ? 'my' : 'opp'} ${pivot[2]}`).index;
    }
    const restId = id(rest);
    const move = [...me.set.moves].sort((a, b) => id(b).length - id(a).length).find((mv) => restId.startsWith(id(mv)));
    if (!move) throw new Error(`${me.set.species} has no move matching "${rest}" (${me.set.moves.join(', ')})`);
    const info = moveInfo(move);
    let targetText = '';
    // Whatever follows the move name is the target.
    const words = rest.trim().split(/\s+/);
    for (let n = 1; n <= words.length; n++) {
      if (id(words.slice(0, n).join(' ')) === id(move)) {
        targetText = words.slice(n).join(' ');
        break;
      }
    }
    const action: Extract<Action, { kind: 'move' }> = { kind: 'move', move: info.name };
    if (tera) action.tera = true;
    if (mega) action.mega = true;
    if (switchTo !== undefined) action.switchTo = switchTo;
    const foe = (1 - side) as SideID;
    if (info.target === 'single-foe') {
      if (/^[12]$/.test(targetText)) action.target = { side: foe, slot: (Number(targetText) - 1) as SlotID };
      else if (targetText) {
        const t2 = this.find(`${foe === 0 ? 'my' : 'opp'} ${targetText}`);
        const s2 = this.slotOf(foe, t2.index);
        if (s2 === undefined) throw new Error(`${t2.p.set.species} is not on the field`);
        action.target = { side: foe, slot: s2 };
      } else {
        const foes = ([0, 1] as SlotID[]).filter((x) => activePokemon(this.state, foe, x));
        if (foes.length !== 1) throw new Error(`${info.name}: which target? (name or 1/2)`);
        action.target = { side: foe, slot: foes[0] };
      }
    } else if (info.target === 'single-ally') {
      action.target = { side, slot: (1 - slot) as SlotID };
    }
    return action;
  }

  private searchOptions(): RecommendOptions {
    const s = this.state;
    return {
      depth: this.settings.depth,
      width: this.settings.width,
      switches: this.settings.switches,
      tera: this.settings.tera,
      mega: this.settings.mega,
      opponentSpreads: this.built.opponentSpreads,
      myTeraUsed: s.sides[0].team.some((p) => p.terastallized),
      oppTeraUsed: s.sides[1].team.some((p) => p.terastallized),
      myMegaUsed: s.sides[0].team.some((p) => p.megaEvolved) || this.built.myMegaUsed,
      oppMegaUsed: s.sides[1].team.some((p) => p.megaEvolved) || this.built.oppMegaUsed,
    };
  }

  private snapshot() {
    this.history.push(cloneState(this.state));
  }

  show() {
    const s = this.state;
    const f = s.field;
    const field = [
      f.weather ? `${f.weather}${f.weatherTurns ? ` (${f.weatherTurns})` : ''}` : '',
      f.terrain ? `${f.terrain} Terrain${f.terrainTurns ? ` (${f.terrainTurns})` : ''}` : '',
      f.trickRoom ? `Trick Room (${f.trickRoom})` : '',
    ].filter(Boolean);
    this.out(`Turn ${s.turn}${field.length ? ' | ' + field.join(', ') : ''}`);
    for (const side of [0, 1] as SideID[]) {
      const sd = s.sides[side];
      const conds = [
        sd.tailwind ? `Tailwind (${sd.tailwind})` : '',
        sd.reflect ? `Reflect (${sd.reflect})` : '',
        sd.lightScreen ? `Light Screen (${sd.lightScreen})` : '',
        sd.auroraVeil ? `Aurora Veil (${sd.auroraVeil})` : '',
      ].filter(Boolean);
      this.out(`${side === 0 ? 'You' : 'Opponent'}${conds.length ? ' | ' + conds.join(', ') : ''}`);
      sd.team.forEach((p, i) => {
        const slot = sd.active.indexOf(i);
        const where = slot >= 0 ? `[${slot + 1}]` : '   ';
        const boosts = Object.entries(p.boosts)
          .filter(([, v]) => v)
          .map(([k, v]) => `${k} ${v! > 0 ? '+' : ''}${v}`)
          .join(' ');
        const bits = [
          isUp(p) ? `${Math.round((100 * p.hp) / p.stats.hp)}%` : 'fainted',
          p.status ?? '',
          boosts,
          p.terastallized ? `Tera ${p.set.teraType}` : '',
          p.megaEvolved ? 'Mega' : '',
          p.set.item ? `@ ${p.set.item}` : '(no item)',
          p.lockedMove ? `locked: ${p.lockedMove}` : '',
          p.charging ? `charging ${p.charging.move}` : '',
          p.taunt ? `taunted ${p.taunt}` : '',
          slot >= 0 ? `spe ${effectiveSpeed(s, side, p)}` : '',
        ].filter(Boolean);
        this.out(`  ${where} ${p.set.nickname ?? p.set.species}: ${bits.join(', ')}`);
      });
    }
    if (needsReplacement(s)) this.out('A slot is empty: use "send <name>" (or "rec" for advice).');
  }

  rec() {
    const opts = this.searchOptions();
    if (needsReplacement(this.state)) {
      printReplacement(recommendReplacement(this.state, opts));
      return;
    }
    printRecommendation(this.state, recommend(this.state, opts), this.system);
  }

  turn(text: string) {
    const [mineText, theirsText] = text.split('/');
    if (theirsText === undefined) throw new Error('Write: turn <my slot 1> ; <my slot 2> / <opp slot 1> ; <opp slot 2>');
    const parse = (side: SideID, t: string): JointAction => {
      const [a, b] = t.split(';');
      return [this.parseAction(side, 0, a ?? ''), this.parseAction(side, 1, b ?? '')];
    };
    const actions: [JointAction, JointAction] = [parse(0, mineText), parse(1, theirsText)];
    this.snapshot();
    const log: string[] = [];
    const next = resolveTurn(this.state, actions, { replace: 'none', log });
    // Collapse probabilities: the user corrects anything that went differently.
    for (const side of next.sides)
      for (const p of side.team) {
        if (p.alive < 0.5 || p.hp <= 0) {
          p.alive = 0;
          p.hp = 0;
        } else p.alive = 1;
      }
    for (const side of next.sides)
      side.active = side.active.map((i) => (i !== null && isUp(side.team[i]) ? i : null)) as [number | null, number | null];
    this.state = next;
    for (const l of log) this.out('  ' + l);
    this.out('Simulated. Fix anything that went differently with hp / faint / status / boost, then "rec".');
    this.show();
  }

  exec(line: string): boolean {
    const t = line.trim();
    if (!t) return true;
    const [cmd, ...args] = t.split(/\s+/);
    const rest = t.slice(cmd.length).trim();
    switch (cmd.toLowerCase()) {
      case 'quit':
      case 'exit':
        return false;
      case 'help':
        this.out(INTERACTIVE_HELP);
        break;
      case 'show':
        this.show();
        break;
      case 'rec':
        this.rec();
        break;
      case 'turn':
        this.turn(rest);
        break;
      case 'undo': {
        const prev = this.history.pop();
        if (!prev) throw new Error('Nothing to undo');
        this.state = prev;
        this.show();
        break;
      }
      case 'hp': {
        const m = rest.match(/^(.*\S)\s+(\d+(?:\.\d+)?)%?$/);
        if (!m) throw new Error('Write: hp <name> <percent>');
        const { p } = this.find(m[1]);
        this.snapshot();
        p.hp = (p.stats.hp * Number(m[2])) / 100;
        p.alive = p.hp > 0 ? 1 : 0;
        this.out(`${p.set.species}: ${m[2]}%`);
        break;
      }
      case 'faint': {
        const { p, side, index } = this.find(rest);
        this.snapshot();
        p.hp = 0;
        p.alive = 0;
        const slot = this.slotOf(side, index);
        if (slot !== undefined) this.state.sides[side].active[slot] = null;
        this.out(`${p.set.species} fainted.`);
        break;
      }
      case 'send': {
        const m = rest.match(/^(.*?)(?:\s+([12]))?$/);
        const { p, side, index } = this.find(m![1]);
        if (!isUp(p)) throw new Error(`${p.set.species} has fainted`);
        if (this.slotOf(side, index) !== undefined) throw new Error(`${p.set.species} is already on the field`);
        const sd = this.state.sides[side];
        const slot = m![2] ? ((Number(m![2]) - 1) as SlotID) : emptySlots(this.state, side)[0];
        if (slot === undefined) throw new Error('No empty slot: say which one (1 or 2)');
        this.snapshot();
        const outIdx = sd.active[slot];
        if (outIdx !== null && isUp(sd.team[outIdx])) sd.team[outIdx].boosts = {};
        sd.active[slot] = index;
        p.freshlyIn = true;
        p.protectedLastTurn = false;
        onSwitchIn(this.state, side, p);
        this.out(`${p.set.species} sent into slot ${slot + 1}.`);
        break;
      }
      case 'status': {
        const m = rest.match(/^(.*\S)\s+(brn|par|psn|tox|slp|frz|none)$/i);
        if (!m) throw new Error('Write: status <name> <brn|par|psn|tox|slp|frz|none>');
        const { p } = this.find(m[1]);
        this.snapshot();
        const st = m[2].toLowerCase();
        p.status = st === 'none' ? undefined : (st as Status);
        p.sleepTurns = 0;
        p.toxicCounter = 0;
        this.out(`${p.set.species}: ${st}`);
        break;
      }
      case 'boost': {
        const m = rest.match(/^(.*?)\s+((?:(?:atk|def|spa|spd|spe)\s+[+-]?\d\s*)+|clear)$/i);
        if (!m) throw new Error('Write: boost <name> <stat> <+n|-n> ... or boost <name> clear');
        const { p } = this.find(m[1]);
        this.snapshot();
        if (/^clear$/i.test(m[2])) p.boosts = {};
        else
          for (const [, stat, v] of m[2].matchAll(/(atk|def|spa|spd|spe)\s+([+-]?\d)/gi)) {
            const k = stat.toLowerCase() as BoostID;
            p.boosts[k] = Math.max(-6, Math.min(6, (p.boosts[k] ?? 0) + Number(v)));
          }
        this.out(`${p.set.species}: ${JSON.stringify(p.boosts)}`);
        break;
      }
      case 'item': {
        const m = rest.match(/^(.*\S)\s+none$/i);
        if (!m) throw new Error('Write: item <name> none');
        const { p } = this.find(m[1]);
        this.snapshot();
        p.set = { ...p.set, item: undefined };
        this.out(`${p.set.species} has no item now.`);
        break;
      }
      case 'weather': {
        const map: Record<string, Weather | undefined> = { rain: 'Rain', sun: 'Sun', sand: 'Sand', snow: 'Snow', none: undefined };
        const w = (args[0] ?? '').toLowerCase();
        if (!(w in map)) throw new Error('Write: weather <rain|sun|sand|snow|none> [turns]');
        this.snapshot();
        this.state.field.weather = map[w];
        this.state.field.weatherTurns = map[w] ? Number(args[1] ?? 5) : undefined;
        this.out(`Weather: ${w}`);
        break;
      }
      case 'terrain': {
        const map: Record<string, Terrain | undefined> = { electric: 'Electric', grassy: 'Grassy', psychic: 'Psychic', misty: 'Misty', none: undefined };
        const v = (args[0] ?? '').toLowerCase();
        if (!(v in map)) throw new Error('Write: terrain <electric|grassy|psychic|misty|none> [turns]');
        this.snapshot();
        this.state.field.terrain = map[v];
        this.state.field.terrainTurns = map[v] ? Number(args[1] ?? 5) : undefined;
        this.out(`Terrain: ${v}`);
        break;
      }
      case 'trickroom':
        this.snapshot();
        this.state.field.trickRoom = Number(args[0] ?? 0);
        this.out(`Trick Room: ${this.state.field.trickRoom} turns`);
        break;
      case 'tailwind':
      case 'screen': {
        const side: SideID = /^(my|me)$/i.test(args[0] ?? '') ? 0 : /^opp$/i.test(args[0] ?? '') ? 1 : (-1 as SideID);
        if (side === (-1 as SideID)) throw new Error(`Write: ${cmd} <my|opp> ...`);
        this.snapshot();
        const sd = this.state.sides[side];
        if (cmd === 'tailwind') sd.tailwind = Number(args[1] ?? 0);
        else {
          const kind = (args[1] ?? '').toLowerCase();
          const turns = Number(args[2] ?? 0);
          if (kind === 'reflect') sd.reflect = turns;
          else if (kind === 'lightscreen') sd.lightScreen = turns;
          else if (kind === 'veil') sd.auroraVeil = turns;
          else throw new Error('Write: screen <my|opp> <reflect|lightscreen|veil> <turns>');
        }
        this.out('OK');
        break;
      }
      case 'set': {
        const [key, val] = args;
        if (key === 'depth' || key === 'width') this.settings[key] = Number(val);
        else if (key === 'switches' || key === 'tera' || key === 'mega') this.settings[key] = val === 'on';
        else throw new Error('Write: set depth <n> | set width <n> | set switches|tera|mega on|off');
        this.out(`${key} = ${val}`);
        break;
      }
      case 'save': {
        if (!args[0]) throw new Error('Write: save <file.json>');
        writeFileSync(args[0], JSON.stringify(exportBoard(this.state), null, 2) + '\n');
        this.out(`Saved ${args[0]}`);
        break;
      }
      default:
        throw new Error(`Unknown command "${cmd}" (type help)`);
    }
    return true;
  }
}

/** Write the current board in the --state JSON format. */
export function exportBoard(s: BattleState): BoardInput {
  const sideInput = (side: SideID): SideStateInput => {
    const sd = s.sides[side];
    const label = (p: BattlePokemon) => p.set.nickname ?? (p.megaEvolved ? dex.species.get(p.set.species).baseSpecies : p.set.species);
    const active = sd.active.filter((i): i is number => i !== null).map((i) => label(sd.team[i]));
    const bench = sd.team.map((_, i) => i).filter((i) => !sd.active.includes(i)).map((i) => label(sd.team[i]));
    const pokemon: SideStateInput['pokemon'] = {};
    for (const p of sd.team) {
      pokemon[label(p)] = {
        hp: Math.round((1000 * p.hp) / p.stats.hp) / 10,
        fainted: !isUp(p) || undefined,
        status: p.status,
        boosts: Object.keys(p.boosts).length ? { ...p.boosts } : undefined,
        terastallized: p.terastallized || undefined,
        megaEvolved: p.megaEvolved || undefined,
        notFresh: !p.freshlyIn || undefined,
        protectedLastTurn: p.protectedLastTurn || undefined,
        taunt: p.taunt || undefined,
        sleepTurns: p.status === 'slp' && p.sleepTurns ? p.sleepTurns : undefined,
        lockedMove: p.lockedMove,
        itemLost: (!p.set.item && !megaForme(p.set)) || undefined,
      };
    }
    return {
      active: (active.length ? active : [bench[0]]) as [string, string] | [string],
      bench,
      tailwind: sd.tailwind || undefined,
      reflect: sd.reflect || undefined,
      lightScreen: sd.lightScreen || undefined,
      auroraVeil: sd.auroraVeil || undefined,
      pokemon,
    };
  };
  return { turn: s.turn, field: { ...s.field }, me: sideInput(0), opp: sideInput(1), applyLeadAbilities: false };
}

export function startInteractive(built: BuiltBoard, system: StatSystem, settings: SessionSettings) {
  const session = new Session(built, system, settings);
  console.log('Interactive mode. Type "help" for commands, "rec" for a recommendation.\n');
  session.show();
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '\nvgc> ' });
  rl.prompt();
  rl.on('line', (line) => {
    try {
      if (!session.exec(line)) {
        rl.close();
        return;
      }
    } catch (e) {
      console.log(`! ${(e as Error).message}`);
    }
    rl.prompt();
  });
}
