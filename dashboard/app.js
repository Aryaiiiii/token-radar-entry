'use strict';
/* Token Radar dashboard. No network, no framework: window.RADAR (data.js)
   is decoded, filtered, sorted and rendered here. Row arrays are positional
   to keep the whole dashboard source inside the dossier's 64 KB text cap:
   [rank, slug, name, categoryIdx, chains, tvl, change7d, ageDays, status,
    implied, low, high, confidence, capital, growthF, ageF, confF, raw,
    playbookKey, listedAt]   money in $k; status 1 = watchlist, 0 = early.
   peers[category] = [n, nEff, p25, median, p75, rawMedian, source, examples] */
const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const rows = D.rows.map((a) => ({
  rank: a[0], slug: a[1], name: a[2], category: D.categories[a[3]],
  chains: a[4] ? a[4].split('|') : [], tvl: a[5] * 1000, change: a[6], age: a[7],
  status: a[8], implied: a[9] * 1000, low: a[10] * 1000, high: a[11] * 1000, conf: a[12],
  capital: a[13] * 1000, growthF: a[14], ageF: a[15], confF: a[16], raw: a[17] * 1000,
  playbook: a[18], listed: a[19],
  get density() { return this.implied / this.tvl; },
  get grade() { return this.conf >= 75 ? 'A' : this.conf >= 60 ? 'B' : this.conf >= 45 ? 'C' : 'D'; },
}));
const bySlug = new Map(rows.map((r) => [r.slug, r]));
const logMin = Math.log(Math.min(...rows.map((r) => r.low)));
const logMax = Math.log(Math.max(...rows.map((r) => r.high)));
const pos = (v) => Math.min(100, Math.max(0, ((Math.log(v) - logMin) / (logMax - logMin)) * 100));

function money(v) {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
  if (v >= 1e3) return '$' + Math.round(v / 1e3) + 'k';
  return '$' + Math.round(v);
}
const pct = (v) => (v === null ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%');
const factor = (v) => '× ' + v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0');

/* Farm steps are rebuilt from the same templates + playbooks the model used
   for board.json (shipped once in data.js), so page and board agree word
   for word. */
function gasBudget(chain) {
  if (chain === 'Ethereum') return '$40-120 in gas for the whole plan; batch actions and avoid peak hours';
  if (chain === 'Bitcoin') return '$15-60 in network fees; use one consolidated UTXO and slow fee settings';
  if (['Solana', 'Sui', 'Aptos', 'Near', 'Algorand', 'Stellar', 'Ripple', 'Tron'].includes(chain))
    return 'under $5 in network fees for the whole plan';
  return '$5-25 in gas for the whole plan on this chain';
}
function farmSteps(r) {
  const book = D.playbooks[r.playbook];
  const chain = r.chains[0] || 'its main chain';
  const vars = Object.assign({}, book, {
    name: r.name, chain,
    other: r.chains.length > 1 ? ' (also on ' + r.chains.slice(1, 3).join(', ') + ')' : '',
    capital: money(r.capital), half: money(r.capital / 2),
    gas: gasBudget(chain), tvl: money(r.tvl),
  });
  return D.templates.map((t) => t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '{' + k + '}'));
}
function invalidators(r) {
  const p = D.peers[r.category];
  const out = [];
  if (p[0] === 0) out.push('No tokenized ' + r.category + ' peer at $10M+ TVL: priced off the global median, so the category could be worth far less.');
  else if (p[0] <= 2) out.push('Only ' + p[0] + ' tokenized peer(s) in category: the median is shrunk to global and still fragile.');
  if (r.change !== null && r.change < -10) out.push('TVL fell ' + Math.abs(r.change).toFixed(1) + '% in 7 days: momentum adjustment is a guess until it stabilises.');
  if (r.change === null) out.push('No 7d TVL change reported: momentum unknown, factor penalised.');
  if (r.age === null) out.push('No listed date in snapshot: age unknown, factor penalised.');
  else if (r.age > 1095) out.push('Tracked ' + Math.floor(r.age / 365) + '+ years with no token recorded: it may simply never issue one.');
  else if (r.age < 90) out.push('Tracked under 90 days: TVL may be launch incentives, not durable demand.');
  if (r.chains.length === 1) out.push('Single-chain (' + r.chains[0] + '): chain-level failure or incentive end hits the whole position.');
  out.push('Snapshot has no fees/revenue: a high-TVL, zero-fee protocol prices the same as a profitable one here.');
  return out.slice(0, 4);
}

/* ---- state: seeded from the URL so a view can be linked (and shot) ---- */
const params = new URLSearchParams(location.search);
const state = {
  q: params.get('q') || '', cat: params.get('cat') || '', chain: params.get('chain') || '',
  status: params.get('status') || '', conf: Number(params.get('conf') || 0),
  sort: params.get('sort') || 'rank', dir: 1,
  selected: params.get('sel') || (location.hash ? location.hash.slice(1) : '') || rows[0].slug,
};
if (!bySlug.has(state.selected)) state.selected = rows[0].slug;

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  const out = rows.filter((r) =>
    (!q || (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().includes(q)) &&
    (!state.cat || r.category === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (state.status === '' || r.status === Number(state.status)) &&
    r.conf >= state.conf);
  const key = {
    rank: (r) => r.rank, name: (r) => r.name.toLowerCase(), tvl: (r) => -r.tvl,
    change: (r) => -(r.change ?? -999), implied: (r) => -r.implied,
    density: (r) => -r.density, conf: (r) => -r.conf, capital: (r) => r.capital,
  }[state.sort] || ((r) => r.rank);
  return out.sort((a, b) => {
    const ka = key(a), kb = key(b);
    return (ka < kb ? -1 : ka > kb ? 1 : a.rank - b.rank) * state.dir;
  });
}

function rangeBar(r) {
  return '<div class="range-bar"><div class="range-fill" style="left:' + pos(r.low) + '%;width:' +
    Math.max(1.5, pos(r.high) - pos(r.low)) + '%"></div><div class="range-dot" style="left:' +
    pos(r.implied) + '%"></div></div>';
}

function renderTable() {
  const vis = visibleRows();
  $('count').textContent = vis.length + ' of ' + rows.length + ' protocols';
  $('empty').hidden = vis.length > 0;
  $('tbody').innerHTML = vis.map((r) => {
    const chg = r.change === null ? 'flat' : r.change > 0.05 ? 'up' : r.change < -0.05 ? 'down' : 'flat';
    return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.selected ? ' class="selected"' : '') + '>' +
      '<td class="rank">' + r.rank + '</td>' +
      '<td><span class="proto-name">' + esc(r.name) + '</span>' +
      '<span class="badge ' + (r.status ? 'watch' : 'early') + '">' + (r.status ? 'watchlist' : 'early') + '</span>' +
      '<span class="proto-sub">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + '</span></td>' +
      '<td class="money">' + money(r.tvl) + '</td>' +
      '<td class="money num ' + chg + '">' + pct(r.change) + '</td>' +
      '<td class="money num implied">' + money(r.implied) + '</td>' +
      '<td class="range-cell">' + rangeBar(r) + '<span class="range-text">' + money(r.low) + ' – ' + money(r.high) + '</span></td>' +
      '<td class="num"><span class="conf ' + r.grade + '" title="confidence ' + r.conf + '/100">' + r.grade + ' ' + r.conf + '</span></td></tr>';
  }).join('');
  document.querySelectorAll('th.sortable').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.sort === state.sort);
    th.textContent = th.textContent.replace(/ [↑↓]$/, '') +
      (th.dataset.sort === state.sort ? (state.dir === 1 ? ' ↓' : ' ↑') : '');
  });
}

function renderDetail() {
  const r = bySlug.get(state.selected);
  const p = D.peers[r.category];
  const book = D.playbooks[r.playbook];
  const steps = farmSteps(r);
  const ageText = r.age === null ? 'unknown' : r.age < 365 ? r.age + ' days' : (r.age / 365).toFixed(1) + ' years';
  $('detail').innerHTML =
    '<p class="rankline">Rank #' + r.rank + ' · ' + (r.status ? 'watchlist' : 'early, below the $50M floor') + '</p>' +
    '<h2>' + esc(r.name) + '</h2>' +
    '<p class="slug">' + esc(r.slug) + ' · ' + esc(r.category) + ' · records no token</p>' +
    '<div class="big-ev"><strong>' + money(r.implied) + '</strong><span>risk-adjusted implied value<br>range ' +
      money(r.low) + ' – ' + money(r.high) + ' (peer p25–p75)</span></div>' + rangeBar(r) +
    '<dl class="kv">' +
    '<dt>TVL (snapshot)</dt><dd>' + money(r.tvl) + '</dd>' +
    '<dt>7d TVL change</dt><dd>' + pct(r.change) + '</dd>' +
     '<dt>Chains</dt><dd>' + esc(r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '') || '—') + '</dd>' +
    '<dt>Tracked since</dt><dd>' + (r.listed || 'not reported') + ' (' + ageText + ')</dd>' +
    '<dt>Value density</dt><dd>' + r.density.toFixed(3) + ' EV per $1 TVL</dd>' +
    '<dt>Confidence</dt><dd>' + r.grade + ' · ' + r.conf + '/100</dd></dl>' +

    '<h3>Formula audit</h3><table class="audit">' +
    '<tr><td>TVL × blended peer median (' + p[3].toFixed(3) + ' mcap/TVL)</td><td>' + money(r.raw) + '</td></tr>' +
    '<tr><td>Pre-token haircut</td><td>' + factor(D.haircut) + '</td></tr>' +
    '<tr><td>Growth factor (7d ' + pct(r.change) + ', damped)</td><td>' + factor(r.growthF) + '</td></tr>' +
    '<tr><td>Age factor (' + ageText + ' without a token)</td><td>' + factor(r.ageF) + '</td></tr>' +
    '<tr><td>Confidence shrink</td><td>' + factor(r.confF) + '</td></tr>' +
    '<tr class="total"><td>Implied EV</td><td>' + money(r.implied) + '</td></tr></table>' +

    '<h3>Peer evidence</h3><dl class="kv">' +
    '<dt>Peer set</dt><dd>' + esc(p[6]) + '</dd>' +
    '<dt>Tokenized peers</dt><dd>' + p[0] + ' (effective ' + p[1] + ')</dd>' +
    '<dt>Category median, raw</dt><dd>' + p[5].toFixed(3) + '</dd>' +
    '<dt>Blended p25 / median / p75</dt><dd>' + p[2].toFixed(3) + ' / ' + p[3].toFixed(3) + ' / ' + p[4].toFixed(3) + '</dd></dl>' +
    (p[7] ? '<p class="note">Live-token peers (context, not board rows): ' + esc(p[7]) + '.</p>'
          : '<p class="note">No live-token peer in this category at $10M+ TVL; the global peer median prices this row.</p>') +

    '<h3 id="farm">Farm plan</h3><div class="plan-meta"><span>capital ≈ ' + money(r.capital) + '</span>' +
    '<span>' + esc(book.hours) + '</span><span>' + esc(book.weeks) + '</span>' +
    '<span>chain: ' + esc(r.chains[0] || '—') + '</span></div>' +
    '<ol class="farm">' + steps.map((s, i) =>
      '<li' + (i === steps.length - 1 ? ' class="exit"' : '') + '>' + esc(s) + '</li>').join('') + '</ol>' +

    '<h3>What would invalidate this</h3><ul class="invalid">' +
    invalidators(r).map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>' +
    '<p class="note">Implied value prices a hypothetical token if this record stayed as it is. ' +
    'It does not predict that a token will launch, and the snapshot does not say a points programme exists.</p>';
}

function render() { renderTable(); renderDetail(); }

function initControls() {
  $('asof').textContent = D.asOf;
  $('empty-n').textContent = rows.length;
  const watch = rows.filter((r) => r.status === 1).length;
  const totalEv = rows.reduce((s, r) => s + r.implied, 0);
  $('stats').innerHTML =
    '<div><dt>Board rows</dt><dd>' + rows.length + '</dd></div>' +
    '<div><dt>Watchlist covered</dt><dd>' + watch + ' <small>/ ' + D.watchlist + '</small></dd></div>' +
    '<div><dt>Early (&lt;$50M)</dt><dd>' + (rows.length - watch) + '</dd></div>' +
    '<div><dt>Sum of implied EV</dt><dd>' + money(totalEv) + '</dd></div>';
  const catSel = $('cat');
  D.categories.forEach((c) => catSel.insertAdjacentHTML('beforeend',
    '<option value="' + esc(c) + '">' + esc(c) + '</option>'));
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  const chainSel = $('chain');
  chains.forEach((c) => chainSel.insertAdjacentHTML('beforeend',
    '<option value="' + esc(c) + '">' + esc(c) + '</option>'));
  $('q').value = state.q; catSel.value = state.cat; chainSel.value = state.chain;
  $('status').value = state.status; $('conf').value = String(state.conf); $('sort').value = state.sort;
  $('q').addEventListener('input', (e) => { state.q = e.target.value; renderTable(); });
  catSel.addEventListener('change', (e) => { state.cat = e.target.value; renderTable(); });
  chainSel.addEventListener('change', (e) => { state.chain = e.target.value; renderTable(); });
  $('status').addEventListener('change', (e) => { state.status = e.target.value; renderTable(); });
  $('conf').addEventListener('change', (e) => { state.conf = Number(e.target.value); renderTable(); });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; state.dir = 1; renderTable(); });
  document.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
    if (state.sort === th.dataset.sort) state.dir *= -1;
    else { state.sort = th.dataset.sort; state.dir = 1; $('sort').value = state.sort; }
    renderTable();
  }));
  $('tbody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-slug]');
    if (!tr) return;
    state.selected = tr.dataset.slug;
    history.replaceState(null, '', '#' + state.selected);
    render();
  });
}

initControls();
render();
/* Linkable views: ?sel=<slug> opens that detail in frame, ?view=method
   jumps to the method. Also how the entry's screenshots were taken. */
if (params.get('view') === 'method') $('method').scrollIntoView({ behavior: 'instant' });
else if (params.get('view') === 'farm') { document.body.classList.add('farm-view'); $('farm').scrollIntoView({ block: 'start', behavior: 'instant' }); }
else if (params.get('sel')) $('detail').scrollIntoView({ block: 'start', behavior: 'instant' });
