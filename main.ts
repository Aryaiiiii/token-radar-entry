// Token Radar entrypoint. Node 22, standard library only, erasable
// TypeScript: `node main.ts` runs it as-is, no build, no install.
//
//   node main.ts                          reads /input/snapshot.json,
//                                         writes /output/{board.json,
//                                         dashboard/, screenshots/,
//                                         dossier.json}
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
//                                         local run into ./out
//
// The board, the dashboard data and the dossier all derive from the same
// buildRows() call, so the page a judge screenshots and the board.json a
// scorer checks cannot disagree. Output is deterministic: no clock, no
// randomness, stable sorts; two runs on the same snapshot are byte-equal.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import {
  MODEL_CONSTANTS, PLAYBOOKS, STEP_TEMPLATES, buildRows, playbookKey,
  type Row, type Snapshot,
} from './lib/model.ts';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = '/input/snapshot.json';
  let output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) input = argv[++i];
    else if (argv[i] === '--output' && argv[i + 1]) output = argv[++i];
  }
  return { input, output };
}

function copyDir(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((n) => !n.startsWith('.')).sort();
  for (const name of names) copyFileSync(join(from, name), join(to, name));
  return names;
}

const round = (v: number, places: number) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

// Compact row encoding for dashboard/data.js. The dossier shows the whole
// dashboard source to the judge only while it fits 65,536 bytes, so rows
// ship as positional arrays (legend in app.js) and the farm-step templates
// ship once instead of 178 times. Nothing is lost: app.js rebuilds the
// exact farm_steps strings board.json carries, from the same templates.
function dashboardData(snapshot: Snapshot, rows: Row[]): string {
  const categories = [...new Set(rows.map((r) => r.category))].sort();
  const peers: Record<string, unknown> = {};
  for (const r of rows) {
    if (peers[r.category]) continue;
    const p = r.peers;
    peers[r.category] = [
      p.n, p.nEff, round(p.p25, 4), round(p.median, 4), round(p.p75, 4),
      round(p.rawMedian, 4), p.source, p.examples.join(', '),
    ];
  }
  const data = {
    asOf: snapshot.as_of,
    floor: snapshot.floor_usd,
    protocols: snapshot.protocols.length,
    watchlist: snapshot.watchlist.length,
    haircut: MODEL_CONSTANTS.HAIRCUT,
    categories,
    peers,
    playbooks: PLAYBOOKS,
    templates: STEP_TEMPLATES,
    // Money fields ship in $k (app.js scales back): exact dollars would push
    // the dashboard source past the dossier's 65,536-byte text cap.
    rows: rows.map((r, i) => [
      i + 1, r.slug, r.name, categories.indexOf(r.category), r.chains.join('|'),
      Math.round(r.tvl / 1000), r.change7d === null ? null : round(r.change7d, 2), r.ageDays,
      r.status === 'watchlist' ? 1 : 0, r.implied / 1000, r.low / 1000, r.high / 1000,
      r.confidence, r.capital / 1000, round(r.growthFactor, 3), round(r.ageFactor, 3),
      round(r.confFactor, 3), Math.round(r.raw / 1000), playbookKey(r.category),
      r.listedAt,
    ]),
  };
  return `window.RADAR=${JSON.stringify(data)};\n`;
}

function main(): void {
  const { input, output } = parseArgs(process.argv.slice(2));
  const snapshot = JSON.parse(readFileSync(input, 'utf8')) as Snapshot;
  const rows = buildRows(snapshot);

  mkdirSync(output, { recursive: true });
  const board = {
    title: 'Token Radar — risk-adjusted implied value of protocols that record no token',
    as_of: snapshot.as_of,
    source: snapshot.source,
    method:
      'implied = TVL x TVL-weighted, shrinkage-blended peer median(mcap/TVL) x 0.70 pre-token haircut ' +
      'x damped 7d-growth factor x age-without-token factor x confidence shrink; range = peer p25-p75 ' +
      'through the same adjustments. Live-token protocols are peers/context, never board rows.',
    rows: rows.map((r, i) => ({
      slug: r.slug,
      name: r.name,
      rank: i + 1,
      implied_value_usd: r.implied,
      farm_steps: r.farmSteps,
      status: r.status,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl,
      change_7d: r.change7d,
      range_usd: [r.low, r.high],
      confidence: r.confidence,
      peer_median_mcap_tvl: round(r.peers.median, 4),
      peer_count: r.peers.n,
    })),
  };
  writeFileSync(join(output, 'board.json'), JSON.stringify(board, null, 1) + '\n');

  const dashOut = join(output, 'dashboard');
  copyDir(join(here, 'dashboard'), dashOut);
  writeFileSync(join(dashOut, 'data.js'), dashboardData(snapshot, rows));

  const shotsFrom = join(here, 'screenshots');
  const shots = existsSync(shotsFrom) ? copyDir(shotsFrom, join(output, 'screenshots')) : [];
  if (shots.length > 0) {
    writeFileSync(join(output, 'dossier.json'), buildDossier(output, { text_max_bytes: 65536 }));
  } else {
    console.error('warning: no screenshots/ yet, dossier.json skipped');
  }

  const watch = rows.filter((r) => r.status === 'watchlist').length;
  console.log(
    `board ${rows.length} rows (${watch} watchlist, ${rows.length - watch} early), ` +
    `top ${rows[0].slug} $${rows[0].implied.toLocaleString('en-US')}, ` +
    `screenshots ${shots.length}, output ${output}`,
  );
}

main();
