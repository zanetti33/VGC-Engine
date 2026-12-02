/**
 * Download a regulation from Pokémon Showdown's open-source data and save it as
 * data/regulations/<id>.json for the engine.
 *
 *   npm run sync:regulation -- --list
 *   npm run sync:regulation -- --format "[Gen 9 Champions] VGC 2026 Reg M-D" --id champions-reg-m-d
 *   npm run sync:regulation -- --format "..." --id ... --ref <commit sha>     (pin a version)
 *
 * Source: https://github.com/smogon/pokemon-showdown (MIT). Showdown adds every new regulation
 * within days of release: config/formats.ts has the format rules and bans, data/mods/<mod>/ the
 * game's roster, learnsets and changed moves. Files are only read as text, never executed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildRegulation, findFormat } from '../src/regulation/build.js';
import { parseFormats } from '../src/regulation/showdown-parse.js';

const REPO = 'smogon/pokemon-showdown';

async function get(path: string, ref: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${REPO}/${ref}/${path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function getOptional(path: string, ref: string): Promise<string | undefined> {
  try {
    return await get(path, ref);
  } catch {
    return undefined;
  }
}

/** Resolve a branch name to a commit so the saved file says exactly which data it came from. */
async function resolveRef(ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${ref}`, { headers: { Accept: 'application/vnd.github.sha' } });
    if (res.ok) return (await res.text()).trim();
  } catch {
    // fall through
  }
  return ref;
}

async function main() {
  const { values } = parseArgs({
    options: {
      format: { type: 'string' },
      id: { type: 'string' },
      ref: { type: 'string', default: 'master' },
      out: { type: 'string', default: 'data/regulations' },
      list: { type: 'boolean', default: false },
    },
  });
  const ref = await resolveRef(values.ref!);
  const formats = await get('config/formats.ts', ref);
  if (values.list || !values.format) {
    const names = parseFormats(formats)
      .filter((f) => /vgc|champions|doubles/i.test(f.name))
      .map((f) => `  ${f.name}${f.mod ? `  (mod: ${f.mod})` : ''}`);
    console.log(`Formats at ${REPO}@${ref}:\n${names.join('\n')}`);
    if (!values.format) console.log('\nPick one with --format "<name>" --id <file-id>');
    return;
  }
  const format = findFormat(formats, values.format);
  const mod = format.mod ?? 'gen9';
  const base = `data/mods/${mod}`;
  const files = [
    'config/formats.ts',
    `${base}/formats-data.ts`,
    `${base}/learnsets.ts`,
    `${base}/moves.ts`,
    `${base}/items.ts`,
    `${base}/abilities.ts`,
    `${base}/conditions.ts`,
    'data/rulesets.ts',
    `${base}/rulesets.ts`,
  ];
  const [formatsData, learnsets, moves, items, abilities, conditions, baseRules, modRules] = await Promise.all([
    get(files[1], ref),
    get(files[2], ref),
    getOptional(files[3], ref),
    getOptional(files[4], ref),
    getOptional(files[5], ref),
    getOptional(files[6], ref),
    getOptional(files[7], ref),
    getOptional(files[8], ref),
  ]);
  const id = values.id ?? format.name.toLowerCase().replace(/^\[gen 9 /, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const reg = buildRegulation(
    { formats, formatsData, learnsets, moves, items, abilities, conditions, rulesets: [baseRules, modRules].filter((x): x is string => !!x) },
    { formatName: format.name, id, ref, repository: REPO, fetchedAt: new Date().toISOString(), files },
  );
  mkdirSync(values.out!, { recursive: true });
  const path = `${values.out}/${id}.json`;
  writeFileSync(path, JSON.stringify(reg, null, 1) + '\n');
  console.log(`Saved ${path}`);
  console.log(`  ${reg.legalSpecies.length} legal species, ${reg.legalItems.length} legal items, ${Object.keys(reg.moveOverrides).length} changed moves`);
  console.log(`  bans: ${reg.banlist.join(', ') || '(none)'}`);
  const code = reg.changedInCode;
  console.log(`  changed in code (not fully modelled): ${code.moves.length} moves, ${code.abilities.length} abilities, ${code.items.length} items, conditions: ${code.conditions.join(', ')}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
