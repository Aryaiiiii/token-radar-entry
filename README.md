# Token Radar

A token launch radar for make.fun's `token-radar-01`: protocols that record
no token, ranked by risk-adjusted implied value, each with a concrete farm
plan. Built from the sealed snapshot only — no network, no dependencies,
Node 22 standard library, erasable TypeScript.

## Run it

```sh
# competition layout: reads /input/snapshot.json, writes /output/
node main.ts

# local layout
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

Output: `board.json` (ranked rows with farm steps), `dashboard/`
(static page + generated `data.js`), `screenshots/`, and `dossier.json`
written with `buildDossier` from `vendor/makefun-board.ts`. Two runs on the
same snapshot are byte-identical.

Open `out/dashboard/index.html` in a browser. The board is sortable
(column headers or the sort menu) and filterable (search, category, chain,
watchlist/early status, confidence); clicking a row opens its detail:
formula audit, peer evidence, farm plan, invalidators. Views are linkable,
e.g. `index.html?cat=RWA&conf=65`, `index.html#onre`.

## The model

The snapshot has no fees or revenue, so implied value is anchored to what
the market already pays for comparable tokenized protocols:

```
implied EV = TVL × blended peer median(mcap/TVL)
             × 0.70          pre-token haircut
             × growth factor 7d TVL change, clamped ±30%, damped
             × age factor    time tracked with no token recorded
             × confidence shrink (peer evidence + completeness)
range      = peer p25–p75 through the same adjustments
```

Peer ratios are winsorized to the global p10–p90. A category's median is
shrunk toward the global median (70 tokenized protocols ≥ $25M TVL) with
each peer weighted by `min(1, TVL/$100M)`, so one small misfiled peer cannot
price a whole category; categories with no peer use the global median and
say so in the detail panel.

The board holds all 40 watchlist protocols plus every eligible pre-token
protocol below the $50M floor (138 early rows, 178 total). Above-floor
protocols the watchlist excluded stay excluded — the house rule removed
them for parent/wrapper reasons the snapshot does not carry. Protocols
whose token already trades appear as peer context, never as board rows.

## Farm plans

One playbook per category family (DEX, lending, yield, curator, RWA,
derivatives, CDP/stablecoin, chain, restaking, prediction, generic),
personalised with the protocol's chain, a capital size scaled to its TVL,
gas budget by chain family, weekly hours, and exit rules written in
advance. The snapshot does not say whether any protocol runs a points
programme, so no plan promises points: each is "be a real, sized, durable
user, cheaply, with an exit".

## Limitations

TVL is not revenue; a zero-fee protocol prices like a profitable one here.
"Records no token" is DefiLlama's record, not proof. Peer categories are
DefiLlama's labels, misfiles included — shrinkage limits the damage, it
does not erase it. Implied value prices a hypothetical token if the record
stayed as it is; it does not predict that a token will launch.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — peer statistics, valuation, farm playbooks
- `dashboard/` — `index.html`, `app.css`, `app.js` (data.js is generated)
- `vendor/makefun-board.ts` — make.fun's dossier library, copied as-is
- `screenshots/` — board, detail and filtered views of this dashboard

MIT licensed. `vendor/makefun-board.ts` is make.fun's library, included
under the competition's terms.
