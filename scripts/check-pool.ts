/**
 * Check every team in the benchmark pool: parses, every species/move/item/ability is known to the
 * engine (errors), and the team is legal in the newest Champions regulation (warnings: sheets are
 * kept as published, and Showdown's Champions learnsets can lag behind the game).
 *
 *   npx tsx scripts/check-pool.ts [--pool examples/teams]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { completeTeam } from '../src/arena/match.js';
import { validateTeam } from '../src/data.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';
import { checkLegality } from '../src/regulation/validate.js';

const { values } = parseArgs({ options: { pool: { type: 'string', default: 'examples/teams' } } });
const reg = latestRegulation('champions');
if (!reg) throw new Error('no Champions regulation in data/regulations');
setActiveRegulation(reg);
const files = readdirSync(values.pool!).filter((f) => f.endsWith('.txt')).sort();
let bad = 0;
let warned = 0;
for (const f of files) {
  const problems: string[] = [];
  let legality: string[] = [];
  try {
    const raw = parseTeamRaw(readFileSync(join(values.pool!, f), 'utf8'));
    if (raw.length !== 6) problems.push(`${raw.length} Pokémon instead of 6`);
    const team = applyStatSystem(raw, 'sp').team;
    problems.push(...validateTeam(team));
    legality = checkLegality(team, reg, f);
    completeTeam(team, 'sp'); // stat guessing must work for every set
  } catch (e) {
    problems.push(String(e));
  }
  if (problems.length) {
    bad++;
    console.log(`✗ ${f}\n    ${problems.join('\n    ')}`);
  }
  if (legality.length) {
    warned++;
    console.log(`! ${f} (legality)\n    ${legality.join('\n    ')}`);
  }
}
console.log(`${files.length} teams under ${reg.name}: ${bad} with errors, ${warned} with legality warnings`);
process.exit(bad ? 1 : 0);
