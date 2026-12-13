// Statistik-Tab im Editor: Elo-Verlauf, aktuelle Season und Level-Grenzen.
// Die Zahlen kommen aus /api/stats, also aus allen gespeicherten Faceit-Matches (keine eigene Faceit-Abfrage).
// Matches ohne Elo (Hubs, Turniere) zählen mit, nur Ø pro Match rechnet der Server ohne sie.
import { locale, localeOf, setText, t } from './i18n.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';

/** Faceit CS2 Level-Grenzen und Farben wie auf der Website */
const LEVELS = [0, 501, 751, 901, 1051, 1201, 1351, 1531, 1751, 2001];
const LEVEL_COLORS = ['#b8c1d1', '#46d3b0', '#46d3b0', '#ffd84d', '#ffd84d', '#ffd84d', '#ffd84d', '#ff9a3d', '#ff9a3d', '#ff6b6b'];

let data = null;
/** Gespeicherte Matches für die Liste, neueste zuerst */
let matches = null;
/** Seiten der Match-Liste; Matches pro Seite merkt sich der Browser */
const PER_PAGE = [10, 25, 50, 100];
let perPage = (() => {
  try { const n = Number(localStorage.getItem('fw-matches-per-page')); return PER_PAGE.includes(n) ? n : 25; } catch { return 25; }
})();
let page = 0;
/** Aufgeklappte Matches und geladene Scoreboards ({ teams, maps }, null = Faceit liefert keins) */
const open = new Set();
const boards = new Map();
/** Gewählte Map bei Matches mit mehreren Maps: -1 = alle Maps zusammen */
const mapTab = new Map();
let autoOpened = false;
/** Gewählter Tag (YYYY-MM-DD, Ortszeit) oder '' für alle */
let day = '';
const dayKey = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// l: Sprache für das Zahlenformat, Standard ist die aktuelle
const num = (n, digits = 0, l) => n.toLocaleString(l ? localeOf(l) : locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (n, digits = 0, l) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${num(Math.abs(n), digits, l)}`;
const trendClass = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
// Mehrere Maps (Best-of-3) stehen mit Komma getrennt im Feld
const mapName = (map) => map.split(',').map((one) => one.trim().replace(/^de_/, '').replace(/^\w/, (c) => c.toUpperCase())).join(' · ');
const shortDate = (iso) => new Date(iso).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' });

function svg(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

// text als Funktion (l) => Text: Zahlen in allen Sprachen übereinander, damit Formate wie 1.916 / 1 916 nichts verschieben
function setValue(id, text, cls = '') {
  const node = $(id);
  if (typeof text === 'function') setText(node, text);
  else node.textContent = text;
  node.className = cls;
}

export async function loadStats() {
  const get = (url) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [stats, list] = await Promise.all([get('/api/stats?count=20'), get('/api/matches?limit=1000')]);
  if (stats) data = stats;
  // Die Liste nur neu zeichnen, wenn sich etwas geändert hat (sonst springen Fokus und aufgeklappte Zeilen bei jedem Update)
  const sig = (l) => (l ? `${l.length}:${l[0]?.matchId}:${l.map((m) => `${m.eloChange}/${m.rating}`).join(',')}` : '');
  const changed = list && sig(list) !== sig(matches);
  if (changed) matches = list;
  renderChart();
  renderSeason();
  renderLevels();
  if (changed || !$('matchList').childElementCount) renderMatches();
}

export function renderStats() {
  renderChart();
  renderSeason();
  renderLevels();
  renderMatches();
}

function renderChart() {
  const chart = $('eloChart');
  chart.replaceChildren();
  const points = data?.history ?? [];
  const matches = points.length - 1;
  setText($('chartHead'), 'chartHead', { n: Math.max(matches, 0) });
  setValue('chartElo', data ? (l) => num(data.elo, 0, l) : '–');
  setValue('chartChange', data && matches > 0 ? (l) => signed(data.change, 0, l) : '', trendClass(data?.change ?? 0));
  setValue('trPeak', data && matches > 0 ? (l) => num(data.peak, 0, l) : '–');
  setValue('trLow', data && matches > 0 ? (l) => num(data.low, 0, l) : '–');
  // Ø nur über Matches mit Elo, ältere Server liefern eloMatches noch nicht
  const eloMatches = data?.eloMatches ?? matches;
  setValue('trAvg', data && eloMatches > 0 ? (l) => signed(data.avgPerMatch, 1, l) : '–', trendClass(data?.avgPerMatch ?? 0));

  const W = 600, H = 220, left = 44, right = 8, top = 22, bottom = 28;
  if (matches < 1) {
    svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty' }, chart).textContent = t(data ? 'noMatches' : 'noPlayer');
    chart.setAttribute('aria-label', t('noMatches'));
    $('chartNote').textContent = '';
    return;
  }

  // Wertebereich: Verlauf plus nahe Level-Grenze, auf runde Schritte erweitert
  let lo = data.low, hi = data.peak;
  const next = data.nextLevel;
  if (next && next.elo - hi <= 150) hi = Math.max(hi, next.elo);
  const step = [25, 50, 100, 200, 500].find((s) => (hi - lo) / s <= 4) ?? 1000;
  lo = Math.floor((lo - step / 4) / step) * step;
  hi = Math.ceil((hi + step / 4) / step) * step;
  const x = (i) => left + (i / matches) * (W - left - right);
  const y = (elo) => top + (1 - (elo - lo) / (hi - lo)) * (H - top - bottom);

  for (let v = lo; v <= hi; v += step) {
    svg('line', { x1: left, x2: W - right, y1: y(v), y2: y(v), class: 'grid-line' }, chart);
    svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, chart).textContent = String(v);
  }

  // Gestrichelt: Grenzen zum nächsten Level und zum Level darunter, sofern im Bild
  const levelLines = LEVELS.map((min, i) => ({ min, level: i + 1 })).filter((l) => l.min > 0 && l.min > lo && l.min < hi);
  for (const l of levelLines) {
    svg('line', { x1: left, x2: W - right, y1: y(l.min), y2: y(l.min), class: 'level-line' }, chart);
    svg('text', { x: W - right, y: y(l.min) - 6, 'text-anchor': 'end' }, chart).textContent = `Level ${l.level}`;
  }

  const defs = svg('defs', {}, chart);
  // Fläche nie über den Rahmen hinaus
  const clip = svg('clipPath', { id: 'eloClip' }, defs);
  svg('rect', { x: left, y: top, width: W - left - right, height: H - top - bottom }, clip);
  const grad = svg('linearGradient', { id: 'eloFill', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
  svg('stop', { offset: 0, 'stop-color': '#ff5500', 'stop-opacity': 0.35 }, grad);
  svg('stop', { offset: 1, 'stop-color': '#ff5500', 'stop-opacity': 0 }, grad);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.elo).toFixed(1)}`).join('');
  svg('path', { d: `${line}L${x(matches)},${H - bottom}L${x(0)},${H - bottom}Z`, fill: 'url(#eloFill)', 'clip-path': 'url(#eloClip)' }, chart);
  svg('path', { d: line, fill: 'none', stroke: '#ff5500', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, chart);

  points.forEach((p, i) => {
    if (!p.result) return;
    // Matches ohne Elo (Hub, Turnier) grau, sie lassen die Linie flach
    const color = p.ranked === false || p.hidden ? 'var(--muted)' : p.result === 'W' ? '#46d3b0' : '#ff5500';
    const dot = svg('circle', {
      cx: x(i), cy: y(p.elo), r: i === matches ? 5.5 : 3.5,
      fill: p.estimated ? 'var(--panel)' : color,
      stroke: color,
      class: `dot${p.estimated ? ' estimated' : ''}`,
    }, chart);
    const parts = [p.result, mapName(p.map), new Date(p.finishedAt).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })];
    const note = p.ranked === false || p.hidden ? ` (${t('noElo')})` : p.estimated ? ` (${t('estimated')})` : '';
    svg('title', {}, dot).textContent = `${parts.filter(Boolean).join(' · ')}\n${signed(p.change)} → ${num(p.elo)} Elo${note}`;
  });

  svg('text', { x: left, y: H - 8 }, chart).textContent = shortDate(points[1].finishedAt);
  svg('text', { x: W - right, y: H - 8, 'text-anchor': 'end' }, chart).textContent = shortDate(points[matches].finishedAt);
  chart.setAttribute('aria-label', t('chartAria', { n: matches, a: num(points[0].elo), b: num(data.elo) }));

  const estimated = points.some((p) => p.estimated);
  setText($('chartNote'), (l) => {
    const notes = [t('chartSource', null, l)];
    if (estimated) notes.push(t('chartEstimated', null, l));
    if (next) notes.push(t('chartLevelLine', { l: next.level, e: num(next.elo) }, l));
    return notes.join(' ');
  });
}

function renderSeason() {
  const s = data?.season;
  setText($('seasonSince'), s && 'seasonSince', s && { d: shortDate(s.start) });
  setValue('ssElo', s?.eloChange != null ? (l) => signed(s.eloChange, 0, l) : '–', trendClass(s?.eloChange ?? 0));
  setValue('ssWL', s ? `${s.wins} – ${s.losses}` : '–');
  setValue('ssWr', s?.matches ? `${s.winRate} %` : '–');
  setValue('ssKd', s?.kd != null ? (l) => num(s.kd, 2, l) : '–');
  setValue('ssMap', s?.bestMap ? mapName(s.bestMap) : '–');
  const next = data?.nextLevel;
  setText($('ssNextLabel'), (l) => (next || !data ? t('dtLvl', { l: next?.level ?? '' }, l).trim() : t('dtMaxLvl', null, l)));
  setValue('ssNext', next ? (l) => `${num(next.missing, 0, l)} Elo` : data ? (l) => `${num(data.elo, 0, l)} Elo` : '–');

  if (data && !s) setText($('seasonNote'), 'seasonNoStart');
  else if (s) {
    // Eigene Daten erst ab dem ersten gespeicherten Stand, z. B. wenn FaceitWatchr nach Season-Start eingerichtet wurde
    const late = s.trackedSince && s.trackedSince.slice(0, 10) > s.start;
    const key = (late ? 'seasonNoteLate' : 'seasonNote') + (s.statsFromFaceit ? 'Faceit' : '');
    setText($('seasonNote'), key, { n: s.trackedMatches, d: late ? shortDate(s.trackedSince) : '' });
  } else setText($('seasonNote'), '');
}

function renderLevels() {
  const tiles = $('levelTiles');
  tiles.setAttribute('aria-label', t('levelsAria'));
  tiles.replaceChildren(
    ...LEVELS.map((min, i) => {
      const tile = document.createElement('div');
      tile.setAttribute('role', 'listitem');
      tile.style.setProperty('--lc', LEVEL_COLORS[i]);
      if (data?.level === i + 1) tile.className = 'current';
      const max = LEVELS[i + 1];
      const range = max ? `${i ? min : 100}–${max - 1}` : `${min}+`;
      tile.innerHTML = `<b>${i + 1}</b><span>${range}</span>`;
      if (data?.level === i + 1) tile.title = t('levelCurrent');
      return tile;
    }),
  );
}

// ---- Gespeicherte Matches: aufklappbar mit Stats und Scoreboard (wie die Raids im WowWatchr) ----

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const teamName = (name) => String(name).replace(/^team_/, '');
// HLTV-Rating 1.0: grün ab 1,10, rot unter 0,90
const ratingClass = (r) => (r == null ? '' : r >= 1.1 ? 'up' : r < 0.9 ? 'down' : '');
/** Scoreboard des Matches (i = -1) oder einer Map; undefined = lädt noch, null = keins */
function teamsOf(m, i = -1) {
  const loaded = boards.has(m.matchId) ? boards.get(m.matchId) : m.scoreboard ? { teams: m.scoreboard, maps: [] } : undefined;
  if (!loaded) return loaded;
  return i < 0 ? loaded.teams : loaded.maps?.[i] ?? null;
}

/** Eigenes Rating: gespeichert oder aus dem Scoreboard */
function ownRating(m) {
  if (m.rating != null) return m.rating;
  return teamsOf(m)?.flatMap((t) => t.players).find((p) => p.playerId === m.playerId)?.rating ?? null;
}

function eloCell(m) {
  if (m.ranked === false) return `<span class="elo flat">${esc(t('noElo'))}</span>`;
  if (m.eloChange == null) return '<span class="elo flat">–</span>';
  const title = m.eloEstimated ? ` title="${esc(t('estimated'))}"` : '';
  return `<span class="elo ${trendClass(m.eloChange)}"${title}>${m.eloEstimated ? '~' : ''}${esc(signed(m.eloChange))}</span>`;
}

// one: das Match oder eine einzelne Map daraus (ohne Elo, die gibt es nur fürs ganze Match)
function matchStats(m, one = m) {
  const elo = m.ranked === false ? esc(t('noElo'))
    : m.eloAfter != null ? `${esc(num(m.eloAfter))}${m.eloChange != null ? ` <small>${esc(signed(m.eloChange))}</small>` : ''}`
    : m.eloChange != null ? esc(signed(m.eloChange)) : '–';
  const cells = [
    ['mKills', num(one.kills)], ['mDeaths', num(one.deaths)], ['mAssists', num(one.assists)], ['mKd', num(one.kd, 2)],
    ['mAdr', one.adr != null ? num(one.adr, 1) : '–'], ['mHs', `${num(one.hsPercent)} %`], ['mMvps', one.mvps != null ? num(one.mvps) : '–'],
  ].map(([k, v]) => `<div><dt>${esc(t(k))}</dt><dd>${esc(v)}</dd></div>`);
  const r = one === m ? ownRating(m) : one.rating;
  cells.push(`<div title="${esc(t('mRatingTip'))}"><dt>${esc(t('mRating'))}</dt><dd class="${ratingClass(r)}">${r != null ? esc(num(r, 2)) : '–'}</dd></div>`);
  cells.push(`<div><dt>${esc(t('mElo'))}</dt><dd>${elo}</dd></div>`);
  return `<dl class="match-stats">${cells.join('')}</dl>`;
}

function boardHtml(m, teams) {
  if (teams === undefined) return `<p class="example">${esc(t('aLoading'))}</p>`;
  if (!teams?.length) return `<p class="example">${esc(t('mNoBoard'))}</p>`;
  const top = Math.max(...teams.flatMap((team) => team.players.map((p) => p.kills)));
  const head = ['mPlayer', 'mK', 'mD', 'mA', 'mKd', 'mAdr', 'mHs', 'mRating'].map((k) => `<th scope="col"${k === 'mRating' ? ` title="${esc(t('mRatingTip'))}"` : ''}>${esc(t(k))}</th>`).join('');
  return `<div class="board">${teams.map((team) => `
    <div class="team">
    <div class="team-head${team.won ? ' won' : ''}"><span>${esc(teamName(team.name))}</span><b>${team.score ?? ''}</b></div>
    <table>
      <thead><tr>${head}</tr></thead>
      <tbody>${team.players.map((p) => `<tr class="${p.playerId === m.playerId ? 'me' : ''}">
        <td>${esc(p.nickname)}${p.kills === top ? `<span class="mvp" title="${esc(t('mTop'))}">★</span>` : ''}</td>
        <td>${p.kills}</td><td>${p.deaths}</td><td>${p.assists}</td><td>${esc(num(p.kd, 2))}</td>
        <td>${p.adr != null ? esc(num(p.adr, 1)) : '–'}</td><td>${p.hsPercent}</td>
        <td class="rt ${ratingClass(p.rating)}">${p.rating != null ? esc(num(p.rating, 2)) : '–'}</td></tr>`).join('')}</tbody>
    </table></div>`).join('')}</div>`;
}

function matchRow(m) {
  const isOpen = open.has(m.matchId);
  const at = new Date(m.finishedAt);
  const r = ownRating(m);
  const sub = [r != null ? `${t('mRating')} ${num(r, 2)}` : '', `K/D ${num(m.kd, 2)}`, m.adr != null ? `ADR ${num(m.adr, 1)}` : '', m.matchMvp ? `★ ${t('mTop')}` : ''].filter(Boolean).join(' · ');
  // Mehrere Maps (Best-of-3 in Ligen): oben wählen, ob alle Maps zusammen oder eine einzelne gezeigt werden
  const maps = m.maps?.length > 1 ? m.maps : null;
  const tab = maps ? Math.min(mapTab.get(m.matchId) ?? -1, maps.length - 1) : -1;
  const one = tab < 0 ? m : maps[tab];
  const tabs = maps ? `<div class="map-tabs" role="group" aria-label="${esc(t('mMaps'))}">${[-1, ...maps.keys()].map((i) => {
    const x = i < 0 ? null : maps[i];
    const label = x ? `${mapName(x.map)} <span class="score ${x.result}">${esc(x.score)}</span>` : `${esc(t('mAllMaps'))} <span class="score ${m.result}">${esc(m.score)}</span>`;
    return `<button type="button" class="map-tab" data-map="${i}" aria-pressed="${i === tab}">${label}</button>`;
  }).join('')}</div>` : '';
  const detail = `${tabs}<div class="sub">${esc(t('mStats'))}</div>${matchStats(m, one)}
    ${m.url ? `<a class="match-link" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(t('mOpen'))} ↗</a>` : ''}
    <div class="sub">${esc(t('mScoreboard'))}</div><div class="board-slot">${boardHtml(m, teamsOf(m, tab))}</div>`;
  return `<li class="${isOpen ? 'open' : ''}" data-id="${esc(m.matchId)}">
    <button class="run-row" type="button" aria-expanded="${isOpen}">
      <span class="badge ${m.result}">${esc(m.result)}</span>
      <span class="title"><strong>${esc(mapName(m.map || '–'))}<span class="score">${esc(m.score)}</span></strong><small>${esc(sub)}</small></span>
      <span class="kda" title="${esc(t('mKda'))}">${m.kills} / ${m.deaths} / ${m.assists}</span>
      ${eloCell(m)}
      <span class="when">${esc(at.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' }))}<br>${esc(at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }))}</span>
      <i class="chev" aria-hidden="true"></i></button>
    <div class="detail"${isOpen ? '' : ' hidden'}>${detail}</div></li>`;
}

function renderMatches() {
  const list = $('matchList');
  const all = (matches ?? []).filter((m) => !day || dayKey(m.finishedAt) === day);
  // Datumsfeld nur von erstem bis letztem gespeicherten Tag
  const input = $('matchDay');
  if (matches?.length) {
    input.min = dayKey(matches[matches.length - 1].finishedAt);
    input.max = dayKey(matches[0].finishedAt);
  }
  // Nicht überschreiben, während jemand im Feld ein Datum tippt
  if (input.value !== day && document.activeElement !== input) input.value = day;
  $('matchDayAll').hidden = !day;
  // Beim ersten Öffnen ist das neueste Match aufgeklappt
  if (!autoOpened && all.length) {
    open.add(all[0].matchId);
    autoOpened = true;
  }
  setText($('matchesCount'), all.length ? 'matchesCount' : '', { n: num(all.length) });
  const empty = day ? 'matchesNoDay' : data ? 'noMatches' : 'noPlayer';
  const pages = Math.max(1, Math.ceil(all.length / perPage));
  page = Math.min(page, pages - 1);
  // Fokus in der Liste merken: das Neuzeichnen (z. B. neues Rating im Hintergrund) soll ihn nicht verlieren
  const focusId = list.contains(document.activeElement) ? document.activeElement.closest('li')?.dataset.id : null;
  list.innerHTML = all.slice(page * perPage, (page + 1) * perPage).map(matchRow).join('') || `<li class="empty">${esc(t(empty))}</li>`;
  if (focusId) list.querySelector(`li[data-id="${CSS.escape(focusId)}"] .run-row`)?.focus({ preventScroll: true });
  $('matchPager').hidden = !all.length;
  $('pageInfo').textContent = t('pageOf', { a: page + 1, b: pages });
  $('pagePrev').disabled = page === 0;
  $('pageNext').disabled = page >= pages - 1;
  $('perPage').value = String(perPage);
  for (const li of list.querySelectorAll('li.open')) loadBoard(li);
}

/** Scoreboard nachladen, wenn das Match noch keins gespeichert hat (ältere Matches) */
async function loadBoard(li) {
  const id = li.dataset.id;
  const m = matches?.find((x) => x.matchId === id);
  if (!m || m.scoreboard?.length || boards.has(id)) return;
  boards.set(id, undefined);
  let loaded = null;
  try {
    const res = await fetch(`/api/matches/${encodeURIComponent(id)}/scoreboard`, { cache: 'no-store' });
    if (res.ok) {
      const body = await res.json();
      // Ältere Server schicken nur die Teams
      loaded = Array.isArray(body) ? { teams: body, maps: [] } : { teams: body.teams, maps: body.maps ?? [] };
      // Bei älteren Liga-Matches liest der Server dabei alle Maps neu: Ergebnis und Stats können sich ändern
      if (body.match) {
        const i = matches.findIndex((x) => x.matchId === id);
        if (i >= 0) matches[i] = body.match;
      }
    }
  } catch {}
  boards.set(id, loaded);
  // Ganze Zeile neu: Rating in Kopf und Stats kommt bei älteren Matches erst mit dem Scoreboard
  const row = $('matchList').querySelector(`li[data-id="${CSS.escape(id)}"]`);
  const fresh = matches.find((x) => x.matchId === id);
  if (row && fresh) row.outerHTML = matchRow(fresh);
}

$('matchList').addEventListener('click', (e) => {
  const tabButton = e.target.closest('.map-tab');
  if (tabButton) {
    const li = tabButton.closest('li');
    const m = matches?.find((x) => x.matchId === li.dataset.id);
    if (!m) return;
    mapTab.set(m.matchId, Number(tabButton.dataset.map));
    li.outerHTML = matchRow(m);
    $('matchList').querySelector(`li[data-id="${CSS.escape(m.matchId)}"] .map-tab[data-map="${tabButton.dataset.map}"]`)?.focus();
    return;
  }
  const button = e.target.closest('.run-row');
  if (!button) return;
  const li = button.parentElement;
  const isOpen = li.classList.toggle('open');
  button.setAttribute('aria-expanded', String(isOpen));
  li.querySelector('.detail').hidden = !isOpen;
  if (isOpen) {
    open.add(li.dataset.id);
    loadBoard(li);
  } else open.delete(li.dataset.id);
});

$('matchDay').addEventListener('change', (e) => {
  day = e.target.value;
  page = 0;
  renderMatches();
});
$('matchDayAll').addEventListener('click', () => {
  day = '';
  page = 0;
  renderMatches();
});

// Blättern: danach an den Anfang der Liste, damit man nicht unten auf der neuen Seite landet
function turn(delta) {
  page = Math.max(0, page + delta);
  renderMatches();
  // Wird der gedrückte Pfeil deaktiviert (erste/letzte Seite), den Fokus auf den anderen setzen
  if (document.activeElement?.disabled || document.activeElement === document.body) (delta > 0 ? $('pagePrev') : $('pageNext')).focus();
  $('matchList').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
$('pagePrev').addEventListener('click', () => turn(-1));
$('pageNext').addEventListener('click', () => turn(1));
$('perPage').addEventListener('change', (e) => {
  perPage = Number(e.target.value);
  page = 0;
  try { localStorage.setItem('fw-matches-per-page', String(perPage)); } catch {}
  renderMatches();
});
