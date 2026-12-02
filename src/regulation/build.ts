import { dex } from '../data.js';
import { nestedBlock, numbersIn, parseFormats, parseLearnsets, parseTable, stringsIn, toID, type FormatDef } from './showdown-parse.js';

/** Changes to a move in this format compared to the standard Gen 9 data. */
export interface MoveOverride {
  basePower?: number;
  accuracy?: number | true;
  pp?: number;
  priority?: number;
  type?: string;
  category?: 'Physical' | 'Special' | 'Status';
  target?: string;
  /** Replaced secondary effect (null = removed). Only the parts the engine models are kept. */
  secondary?: { chance: number; volatileStatus?: string; status?: string; boosts?: Record<string, number>; selfBoosts?: Record<string, number> } | null;
  /** Replaced stat changes to the user after hitting (e.g. Make It Rain -2 SpA). */
  selfBoosts?: Record<string, number>;
  flags?: Record<string, number>;
}

/** Everything the engine needs to know about one regulation, as stored in data/regulations/<id>.json. */
export interface Regulation {
  id: string;
  /** Showdown format name, e.g. "[Gen 9 Champions] VGC 2026 Reg M-D". */
  name: string;
  /** Mechanics profile implemented in code (see mechanics.ts). */
  mechanics: 'sv' | 'champions';
  statSystem: 'ev' | 'sp';
  gameType: 'doubles' | 'singles';
  level: number;
  bring: number;
  megaEvolution: boolean;
  terastallization: boolean;
  speciesClause: boolean;
  itemClause: boolean;
  source: { repository: string; ref: string; mod: string; fetchedAt: string; files: string[] };
  rules: string[];
  banlist: string[];
  /** Species ids that may be used (after bans). */
  legalSpecies: string[];
  /** Item ids that may be held (after bans). */
  legalItems: string[];
  /** Species id → move ids it can learn in this game. */
  learnsets: Record<string, string[]>;
  moveOverrides: Record<string, MoveOverride>;
  /** Moves, abilities and items whose effect is changed in code: not modelled beyond the numbers above. */
  changedInCode: { moves: string[]; abilities: string[]; items: string[]; conditions: string[] };
}

export interface ShowdownSources {
  formats: string;
  formatsData: string;
  learnsets: string;
  moves?: string;
  items?: string;
  abilities?: string;
  conditions?: string;
  /** data/rulesets.ts then the mod's rulesets.ts (the mod wins): what "Flat Rules" etc. contain. */
  rulesets?: string[];
}

const MOVE_FIELDS: (keyof MoveOverride)[] = ['basePower', 'accuracy', 'pp', 'priority', 'type', 'category', 'target'];
// Keys the engine reads from the data above (so they are not 'changed in code').
const IGNORED_CODE_KEYS = new Set(['inherit', 'isNonstandard', 'desc', 'shortDesc', 'num', 'name', 'secondary', 'self', 'flags']);

/** Flatten nested "Rule A" → its own ruleset entries we care about (Flat Rules, Standard Doubles...). */
/** Rule name (as an id) -> the rules it pulls in, from rulesets.ts files. */
function rulesetTable(sources: string[] = []): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const src of sources) {
    for (const [id, e] of parseTable(src)) {
      const text = e.body.join('\n').match(/^\t\truleset: \[([^\]]*)\]/m)?.[1];
      if (text !== undefined) out.set(id, stringsIn(text));
    }
  }
  return out;
}

function expandRules(rules: string[], all: FormatDef[], table = new Map<string, string[]>()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (r: string) => {
    if (seen.has(r)) return;
    seen.add(r);
    out.push(r);
    const sub = all.find((f) => f.name === r);
    (sub?.ruleset ?? table.get(toID(r.replace(/\s*=.*$/, ''))) ?? []).forEach(visit);
  };
  rules.forEach(visit);
  return out;
}

export function findFormat(formatsSrc: string, name: string): FormatDef {
  const formats = parseFormats(formatsSrc);
  const f = formats.find((x) => x.name === name) ?? formats.find((x) => toID(x.name) === toID(name));
  if (!f) {
    const options = formats.filter((x) => /champions/i.test(x.name)).map((x) => x.name);
    throw new Error(`Format "${name}" not found. Champions formats: ${options.join(', ')}`);
  }
  return f;
}

export function buildRegulation(
  src: ShowdownSources,
  opts: { formatName: string; id: string; ref: string; repository: string; fetchedAt: string; files: string[] },
): Regulation {
  const format = findFormat(src.formats, opts.formatName);
  const ruleList = expandRules(format.ruleset, parseFormats(src.formats), rulesetTable(src.rulesets));
  const flat = ruleList.some((r) => /^flat rules$/i.test(r));
  const banlist = [...format.banlist, ...(flat ? ['Mythical', 'Restricted Legendary'] : [])];
  const bannedIds = new Set(banlist.map(toID));
  const unbanned = new Set(format.unbanlist.map(toID));

  // Species: legal in the game (Showdown's formats-data for the mod), minus bans and banned tags.
  const formatsData = parseTable(src.formatsData);
  const legalSpecies: string[] = [];
  for (const [id, e] of formatsData) {
    if (e.fields.isNonstandard || e.fields.tier === 'Illegal') continue;
    const species = dex.species.get(id);
    const tags = (species.exists ? species.tags : []).map(toID);
    const banned =
      bannedIds.has(id) ||
      (species.exists && bannedIds.has(toID(species.baseSpecies))) ||
      tags.some((t) => bannedIds.has(t));
    if (banned && !unbanned.has(id)) continue;
    legalSpecies.push(id);
  }

  // Items: the mod switches items on and off relative to standard Gen 9.
  const itemMods = src.items ? parseTable(src.items) : new Map();
  const legalItems: string[] = [];
  for (const item of dex.items.all()) {
    const override = itemMods.get(item.id);
    const nonstandard = override && 'isNonstandard' in override.fields ? override.fields.isNonstandard : item.isNonstandard;
    if (nonstandard) continue;
    if (bannedIds.has(item.id) && !unbanned.has(item.id)) continue;
    legalItems.push(item.id);
  }
  // Items that only exist in the mod data (new Mega Stones not yet in @pkmn/dex).
  for (const [id, e] of itemMods) {
    if (!dex.items.get(id).exists && e.fields.isNonstandard == null && !bannedIds.has(id)) legalItems.push(id);
  }

  const moveOverrides: Record<string, MoveOverride> = {};
  const changedMoves: string[] = [];
  if (src.moves) {
    for (const [id, e] of parseTable(src.moves)) {
      const o: MoveOverride = {};
      for (const k of MOVE_FIELDS) if (k in e.fields) (o as Record<string, unknown>)[k] = e.fields[k];
      const sec = nestedBlock(e.body, 'secondary');
      if (sec === null) o.secondary = null;
      else if (sec !== undefined) {
        const chance = Number(sec.match(/chance: (\d+)/)?.[1] ?? 100);
        const volatileStatus = sec.match(/volatileStatus: ['"](\w+)['"]/)?.[1];
        const status = sec.match(/^\s*status: ['"](\w+)['"]/m)?.[1];
        const boostsText = sec.match(/(?:^|\n)\t*boosts: \{([^}]*)\}/)?.[1];
        const selfText = sec.match(/self: \{[\s\S]*?boosts: \{([^}]*)\}/)?.[1];
        const boostLines = sec.match(/\n?\t{3}boosts: \{\n([\s\S]*?)\n\t{3}\}/)?.[1];
        o.secondary = {
          chance,
          ...(volatileStatus ? { volatileStatus } : {}),
          ...(status ? { status } : {}),
          ...(boostsText || boostLines ? { boosts: numbersIn(boostsText ?? boostLines ?? '') } : {}),
          ...(selfText ? { selfBoosts: numbersIn(selfText) } : {}),
        };
      }
      const self = nestedBlock(e.body, 'self');
      if (self) o.selfBoosts = numbersIn(self.match(/boosts: \{([\s\S]*?)\}/)?.[1] ?? '');
      const flags = nestedBlock(e.body, 'flags');
      if (flags) o.flags = numbersIn(flags);
      if (Object.keys(o).length) moveOverrides[id] = o;
      if (e.codeKeys.some((k) => !IGNORED_CODE_KEYS.has(k))) changedMoves.push(id);
    }
  }
  const changed = (text?: string) =>
    text ? [...parseTable(text)].filter(([, e]) => e.codeKeys.some((k) => !IGNORED_CODE_KEYS.has(k))).map(([id]) => id) : [];

  const learnsets = parseLearnsets(src.learnsets);
  const legalSet = new Set(legalSpecies);
  for (const id of Object.keys(learnsets)) if (!legalSet.has(id) && !legalSet.has(`${id}mega`)) delete learnsets[id];

  const isChampions = /champions/i.test(format.mod ?? '') || /champions/i.test(format.name);
  return {
    id: opts.id,
    name: format.name,
    mechanics: isChampions ? 'champions' : 'sv',
    statSystem: isChampions ? 'sp' : 'ev',
    gameType: format.gameType === 'doubles' ? 'doubles' : 'singles',
    level: 50,
    bring: format.gameType === 'doubles' ? 4 : 3,
    megaEvolution: isChampions,
    terastallization: !isChampions,
    speciesClause: ruleList.some((r) => /species clause/i.test(r)),
    itemClause: ruleList.some((r) => /item clause/i.test(r)),
    source: { repository: opts.repository, ref: opts.ref, mod: format.mod ?? 'gen9', fetchedAt: opts.fetchedAt, files: opts.files },
    rules: ruleList,
    banlist,
    legalSpecies: legalSpecies.sort(),
    legalItems: [...new Set(legalItems)].sort(),
    learnsets,
    moveOverrides,
    changedInCode: {
      moves: changedMoves.sort(),
      abilities: changed(src.abilities).sort(),
      items: changed(src.items).sort(),
      conditions: changed(src.conditions).sort(),
    },
  };
}
