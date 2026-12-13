// Gemeinsamer Renderer für das OBS-Overlay und die Editor-Vorschau.

export const LEVEL_THRESHOLDS = [0, 501, 751, 901, 1051, 1201, 1351, 1531, 1751, 2001];
const SYSTEM_FONTS = ['Arial', 'Verdana', 'Tahoma', 'Segoe UI', 'Impact'];

function levelColor(level) {
  if (level >= 10) return '#fe1f00';
  if (level >= 8) return '#ff6309';
  if (level >= 4) return '#ffc800';
  if (level >= 2) return '#1ce400';
  return '#eeeeee';
}

export function hexToRgba(hex, alpha = 1) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const loadedFonts = new Set();
export function loadFont(family) {
  if (SYSTEM_FONTS.includes(family) || loadedFonts.has(family)) return;
  // Schon per @font-face eingebunden (z. B. lokal auf der Landingpage): nichts nachladen
  if ([...document.fonts].some((f) => f.family.replace(/["']/g, '') === family)) return;
  loadedFonts.add(family);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@400;600;700&display=swap`;
  document.head.appendChild(link);
}

const CROWN_SVG = '<svg viewBox="0 0 24 18" width="100%" height="100%" aria-hidden="true">'
  + '<path d="M2 15 L1 4 L7.5 9 L12 1.5 L16.5 9 L23 4 L22 15 Z" fill="#ffc800" stroke="rgba(0,0,0,.45)" stroke-width="1.2" stroke-linejoin="round"/>'
  + '<rect x="2" y="15" width="20" height="2.5" rx="1" fill="#e0a800"/></svg>';

function el(tag, styles = {}, text) {
  const node = document.createElement(tag);
  Object.assign(node.style, styles);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Faceit-Bilder laufen über den lokalen Cache des Servers. */
export function assetUrl(remote) {
  return `/assets/remote?url=${encodeURIComponent(remote)}`;
}

// Nachbau der Faceit-Level-Symbole: dunkle Scheibe, Bogen über 270° (Lücke unten), Füllung = Level / 10
function arcPath(r, fromDeg, sweepDeg) {
  const point = (deg) => {
    const rad = (deg * Math.PI) / 180;
    return `${(50 + r * Math.sin(rad)).toFixed(2)} ${(50 - r * Math.cos(rad)).toFixed(2)}`;
  };
  return `M ${point(fromDeg)} A ${r} ${r} 0 ${sweepDeg > 180 ? 1 : 0} 1 ${point(fromDeg + sweepDeg)}`;
}

export function levelBadgeSvg(level) {
  // Ohne Elo (Kalibrierung zu Season-Beginn) wie bei Faceit: grauer Ring mit Fragezeichen
  if (level == null) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="48" fill="#1f2125" stroke="#2c2f34" stroke-width="2"/>
    <path d="${arcPath(36, 225, 270)}" fill="none" stroke="#5c5f64" stroke-width="9"/>
    <text x="50" y="51" text-anchor="middle" dominant-baseline="central" font-family="Arial, Helvetica, sans-serif"
      font-weight="700" font-size="38" fill="#9aa0a6">?</text>
  </svg>`;
  }
  const n = Math.min(10, Math.max(1, Math.round(level)));
  const color = levelColor(n);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="48" fill="#1f2125" stroke="#2c2f34" stroke-width="2"/>
    <path d="${arcPath(36, 225, 270)}" fill="none" stroke="#3a3d42" stroke-width="9"/>
    <path d="${arcPath(36, 225, 27 * n)}" fill="none" stroke="${color}" stroke-width="9"/>
    <text x="50" y="51" text-anchor="middle" dominant-baseline="central" font-family="Arial, Helvetica, sans-serif"
      font-weight="700" font-size="${n === 10 ? 32 : 38}" fill="${color}">${n}</text>
  </svg>`;
}

function levelBadge(level, size) {
  const wrap = el('div', { width: `${size * 1.6}px`, height: `${size * 1.6}px` });
  wrap.innerHTML = levelBadgeSvg(level);
  wrap.firstElementChild.style.display = 'block';
  return wrap;
}

function signed(n) {
  return n > 0 ? `+${n}` : String(n);
}

/** Im Standard-Layout (x 240, Schrift 14) enden die fünf Kästen genau mit dem Elo-Balken bei x 400 */
const RECENT_W = 2.086;
const RECENT_GAP = 0.25;

/** Ein Kasten der letzten Matches: nur die Zahl ohne Vorzeichen, Sieg/Niederlage zeigt die Farbe. Ohne bekannte Elo-Änderung ein Strich. */
function recentBox(m, style, size) {
  const color = m.result === 'W' ? style.positiveColor : style.negativeColor;
  const box = el('div', {
    position: 'relative', width: `${size * RECENT_W}px`, height: `${size * 1.4}px`, borderRadius: '4px', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: `${size * 0.95}px`, lineHeight: 1,
    background: hexToRgba(color, 0.25), color,
  });
  box.appendChild(el('span', {}, m.eloChange == null ? '–' : String(Math.abs(m.eloChange))));
  // Match-MVP: kleine Krone mittig auf der oberen Kante
  if (m.mvp) {
    const crown = el('div', { position: 'absolute', left: '50%', top: `${-size * 0.42}px`, width: `${size * 0.8}px`, height: `${size * 0.6}px`, transform: 'translateX(-50%)', lineHeight: 0 });
    crown.innerHTML = CROWN_SVG;
    crown.dataset.crown = '';
    box.appendChild(crown);
  }
  return box;
}

/** Füllstand des Elo-Balkens und die beiden Zahlen darunter (wie bei Faceit: Elo bis zum Abstieg / bis zum nächsten Level) */
function progressParts(level, elo) {
  const idx = Math.min(level, 10) - 1;
  const min = LEVEL_THRESHOLDS[idx];
  const next = LEVEL_THRESHOLDS[idx + 1];
  const pct = next ? Math.max(0, Math.min(1, (elo - min) / (next - min))) : 1;
  return { pct, down: idx > 0 ? String(elo - min + 1) : '', up: next ? String(next - elo) : '' };
}

/** Diese Stats wechseln zwischen All-Time, Season und Session. */
const PERIOD_WIDGETS = new Set(['seasonWinRate', 'kd', 'hsPercent', 'adr', 'matches']);
const PERIODS = ['alltime', 'season', 'session'];

/**
 * Die gewählten Zeiträume, für die es Daten gibt: Season nur mit Season-Start, Session erst ab dem ersten Match.
 * Bleibt keiner übrig, All-Time.
 */
function availablePeriods(style, state) {
  const chosen = style.statsPeriods ?? PERIODS;
  const has = { alltime: true, season: !!state?.season, session: !!state?.session?.matches };
  const list = PERIODS.filter((p) => chosen.includes(p) && has[p]);
  return list.length ? list : ['alltime'];
}

/**
 * Welche Werte gerade zu sehen sind: 'alltime', 'season' oder 'session'. Beim Wechseln hängt die Phase nur an der Uhrzeit,
 * so zeigen OBS und Editor-Vorschau immer dasselbe.
 */
export function statsPeriod(style, state, now = Date.now()) {
  const list = availablePeriods(style, state);
  return list[Math.floor(now / cycleMs(style)) % list.length];
}

function cycleMs(style) {
  return Math.max(3, Number(style.statsCycleSeconds) || 10) * 1000;
}

/** All-Time-, Season- oder Session-Werte für die wechselnden Stats. */
function periodValues(state, period) {
  const p = state?.player;
  const d = period === 'season' ? state?.season : period === 'session' ? state?.session : null;
  if (d) {
    return { matches: d.matches, winRate: d.winRate, kd: d.kd ?? null, hsPercent: d.hsPercent ?? null, adr: d.adr ?? null };
  }
  return p ? { matches: p.matches, winRate: p.winRate, kd: p.kd, hsPercent: p.hsPercent, adr: p.adr } : null;
}

function widgetLabel(widget, period) {
  if (widget.type !== 'seasonWinRate') return widget.label;
  if (period === 'alltime' && widget.altLabel) return widget.altLabel;
  if (period === 'session' && widget.sessionLabel) return widget.sessionLabel;
  return widget.label;
}

/** Baut den Inhalt eines einzelnen Widgets. Gibt null zurück, wenn (noch) keine Daten da sind. */
function widgetContent(widget, style, state, period = 'alltime') {
  const p = state?.player;
  const v = PERIOD_WIDGETS.has(widget.type) ? periodValues(state, period) : null;
  const s = state?.session;
  const size = widget.fontSize;
  const color = widget.color || style.textColor;

  switch (widget.type) {
    case 'avatar': {
      const frame = style.showAvatarFrame && p?.avatarFrame ? p.avatarFrame : '';
      // Das Bild ist immer gleich groß. Der Ring (ohne Rahmen) bzw. der Faceit-Rahmen (136 % wie bei Faceit)
      // liegt außen herum, ohne Platz im Layout zu belegen oder das Bild zu verkleinern.
      const box = { width: `${size}px`, height: `${size}px`, borderRadius: '50%', boxShadow: frame ? 'none' : `0 0 0 2px ${style.accentColor}` };
      let avatar;
      if (p?.avatar) {
        avatar = el('img', { ...box, objectFit: 'cover', display: 'block' });
        avatar.src = assetUrl(p.avatar);
      } else {
        avatar = el(
          'div',
          { ...box, background: style.accentColor, display: 'grid', placeItems: 'center', fontSize: `${size * 0.45}px`, fontWeight: 700, color: '#fff' },
          (p?.nickname ?? '?').charAt(0).toUpperCase(),
        );
      }
      if (!frame) return avatar;
      const wrap = el('div', { position: 'relative', width: `${size}px`, height: `${size}px` });
      const frameImg = el('img', { position: 'absolute', left: '-18%', top: '-18%', width: '136%', height: '136%', pointerEvents: 'none' });
      frameImg.src = assetUrl(frame);
      frameImg.onerror = () => frameImg.remove();
      wrap.append(avatar, frameImg);
      return wrap;
    }
    case 'nickname':
      return p ? el('div', { fontWeight: 700 }, p.nickname) : null;
    case 'level': {
      if (!p) return null;
      if (state?.calibration) return levelBadge(null, size);
      // Hülle, damit die Animation das Abzeichen beim Levelwechsel im richtigen Moment tauschen kann
      const badge = el('div', { display: 'inline-block' });
      badge.dataset.fw = 'level';
      badge.dataset.size = String(size);
      badge.dataset.level = String(p.level);
      badge.appendChild(levelBadge(p.level, size));
      return badge;
    }
    case 'elo': {
      if (!p) return null;
      // Während der Kalibrierung zu Season-Beginn versteckt Faceit die Elo: dann die Bilanz der Matchmaking-Matches
      const c = state?.calibration;
      if (!c) {
        const text = el('div', { fontWeight: 700 }, `${p.elo} ELO`);
        text.dataset.fw = 'elo';
        return text;
      }
      const wrap = el('div', { fontWeight: 700 });
      wrap.append(el('span', { color: style.positiveColor }, `${c.wins}W`), el('span', {}, '\u00a0-\u00a0'), el('span', { color: style.negativeColor }, `${c.losses}L`));
      return wrap;
    }
    case 'eloProgress': {
      if (!p) return null;
      // Während der Placements versteckt Faceit die Elo: leerer Balken mit „?“ statt des Abstands der alten Elo
      const { pct, down, up } = state?.calibration ? { pct: 0, down: '?', up: '?' } : progressParts(p.level, p.elo);
      const wrap = el('div', { width: `${size * 32}px` });
      const bar = el('div', { height: `${Math.max(4, size * 0.5)}px`, borderRadius: '99px', background: 'rgba(255,255,255,0.15)', overflow: 'hidden' });
      const fill = el('div', { width: `${pct * 100}%`, height: '100%', background: style.accentColor });
      fill.dataset.fw = 'bar';
      bar.appendChild(fill);
      wrap.appendChild(bar);
      // Links die Elo bis zum Abstieg ins Level darunter (wie bei Faceit), rechts die Elo bis zum nächsten Level
      const labels = el('div', { marginTop: '3px', color: style.labelColor, display: 'flex', justifyContent: 'space-between' });
      const [downLabel, upLabel] = [el('span', {}, down), el('span', {}, up)];
      downLabel.dataset.fw = 'down';
      upLabel.dataset.fw = 'up';
      labels.append(downLabel, upLabel);
      wrap.appendChild(labels);
      return wrap;
    }
    case 'eloToday': {
      if (!s) return null;
      const c = s.eloChange > 0 ? style.positiveColor : s.eloChange < 0 ? style.negativeColor : color;
      const text = el('div', { fontWeight: 700, color: widget.color || c }, signed(s.eloChange));
      text.dataset.fw = 'today';
      text.dataset.fixedColor = widget.color || '';
      return text;
    }
    case 'sessionRecord': {
      if (!s) return null;
      // Feste Breite für „0W - 0L“, rechtsbündig: Bei zweistelligen Zahlen wächst die Bilanz nach links,
      // im Standard-Layout (x 336, Schrift 18) bleibt das rechte Ende bündig mit dem Elo-Balken bei x 400
      const wrap = el('div', { fontWeight: 700, display: 'flex', justifyContent: 'flex-end', width: `${size * 3.56}px` });
      const [winsEl, lossesEl] = [el('span', { color: style.positiveColor, display: 'inline-block' }, `${s.wins}W`), el('span', { color: style.negativeColor, display: 'inline-block' }, `${s.losses}L`)];
      winsEl.dataset.fw = 'wins';
      lossesEl.dataset.fw = 'losses';
      wrap.append(winsEl, el('span', {}, '\u00a0-\u00a0'), lossesEl);
      return wrap;
    }
    case 'matches':
      return v ? el('div', { fontWeight: 600 }, String(v.matches)) : null;
    case 'seasonWinRate':
      return v ? el('div', { fontWeight: 600 }, `${v.winRate}%`) : null;
    case 'kd':
      return v ? el('div', { fontWeight: 600 }, v.kd == null ? '–' : v.kd.toFixed(2)) : null;
    case 'hsPercent':
      return v ? el('div', { fontWeight: 600 }, v.hsPercent == null ? '–' : `${v.hsPercent}%`) : null;
    case 'adr':
      return v ? el('div', { fontWeight: 600 }, v.adr == null ? '–' : v.adr.toFixed(1)) : null;
    case 'recentResults': {
      if (!p) return null;
      // Ältere Server liefern noch keine recentMatches: dann nur Striche
      const recent = state?.recentMatches?.length ? state.recentMatches : p.recentResults.map((result) => ({ result, eloChange: null }));
      const row = el('div', { display: 'flex', gap: `${size * RECENT_GAP}px`, position: 'relative' });
      for (const m of recent) row.appendChild(recentBox(m, style, size));
      row.dataset.fw = 'recent';
      row.dataset.slot = String(size * (RECENT_W + RECENT_GAP));
      return row;
    }
    default:
      return null;
  }
}

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

/**
 * Wechsel zwischen All-Time, Season und Session: Der alte Wert rollt nach oben weg, der neue kommt von unten nach,
 * von links nach rechts leicht versetzt. Die Beschriftung blendet über.
 */
const SETTLE_MS = 1100 + 1000; // Stats-Wechsel mit bis zu fünf Feldern (760 ms + 4 × 70 ms Versatz), danach 1 s Ruhe
function rollIn(slot, before, index, accent) {
  const delay = index * 70;
  const box = el('div', { position: 'relative', overflow: 'hidden', paddingBottom: '0.08em', marginBottom: '-0.08em' });
  const current = slot.firstChild;
  box.appendChild(current);
  const old = el('div', { position: 'absolute', left: 0, top: 0, pointerEvents: 'none' });
  old.appendChild(before);
  box.appendChild(old);
  slot.appendChild(box);
  const timing = { duration: 520, delay, easing: EASE, fill: 'both' };
  old.animate([{ transform: 'translateY(0)', opacity: 1, filter: 'blur(0)' }, { transform: 'translateY(-90%)', opacity: 0, filter: 'blur(3px)' }], timing);
  current.animate(
    [
      { transform: 'translateY(90%)', opacity: 0, filter: 'blur(3px)', textShadow: `0 0 0 ${accent}` },
      { transform: 'translateY(0)', opacity: 1, filter: 'blur(0)', textShadow: `0 0 12px ${accent}`, offset: 0.7 },
      { transform: 'translateY(0)', opacity: 1, filter: 'blur(0)', textShadow: `0 0 0 ${hexToRgba(accent, 0)}` },
    ],
    { ...timing, duration: 760 },
  ).finished.then(() => {
    // Danach wieder ein schlichtes Element ohne Clipping
    if (box.isConnected) box.replaceWith(current);
  }, () => {});
}

function fadeLabel(label, beforeText, index) {
  const delay = index * 70;
  const old = el('span', { position: 'absolute', left: 0, top: 0 }, beforeText);
  const text = el('span', {}, label.textContent);
  label.style.position = 'relative';
  label.replaceChildren(text, old);
  old.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-60%)' }], { duration: 360, delay, easing: EASE, fill: 'both' });
  text.animate([{ opacity: 0, transform: 'translateY(60%)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 420, delay: delay + 120, easing: EASE, fill: 'both' });
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const COUNT_DELAY_MS = 450;
/** Bei mehreren neuen Kästen (Best-of-3) kommt jeder etwas später als der vorige */
const STAGGER_MS = 160;
/** Maps eines Best-of-3 haben die Match-ID mit „#1“, „#2“ …; ein Match, dessen Maps erst später gelesen wurden, ist kein neues Spiel */
const sameGame = (a, b) => !!a?.matchId && !!b?.matchId && a.matchId.split('#')[0] === b.matchId.split('#')[0];
/** Eine Kurve (ease-out cubic) für Zahlen, Balken und Kästen, damit alles zusammenpasst: CSS-Wert für die Kästen, derselbe Verlauf per Rechnung für die Zahlen */
const EASE_POINTS = [0.215, 0.61, 0.355, 1];
const EASE_COUNT = `cubic-bezier(${EASE_POINTS.join(', ')})`;

function cubicBezier(x1, y1, x2, y2) {
  const [cx, cy] = [3 * x1, 3 * y1];
  const [bx, by] = [3 * (x2 - x1) - cx, 3 * (y2 - y1) - cy];
  const [ax, ay] = [1 - cx - bx, 1 - cy - by];
  const at = (a, b, c, t) => ((a * t + b) * t + c) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let [lo, hi, t] = [0, 1, x];
    for (let i = 0; i < 30; i++) {
      const v = at(ax, bx, cx, t);
      if (Math.abs(v - x) < 1e-5) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return at(ay, by, cy, t);
  };
}
const easeCount = cubicBezier(...EASE_POINTS);

/** Level zu einer Elo (wie bei Faceit nach den Schwellen) */
const levelFor = (elo) => LEVEL_THRESHOLDS.reduce((level, min, i) => (elo >= min ? i + 1 : level), 1);

/**
 * Nach einem neuen Spiel läuft alles gleichzeitig (gleicher Start, gleiche Dauer, gleiche Kurve):
 * „Elo heute“ und die Elo zählen hoch bzw. runter, der Balken füllt oder leert sich mit (bei einem Levelwechsel läuft er
 * über die Grenze ins nächste Level weiter), und der Kasten des Spiels wächst links in die Reihe, während die älteren
 * Kästen nach rechts rücken. Zeichnet das Overlay währenddessen neu (z. B. beim Wechsel der Stats), läuft die Animation
 * an der gleichen Stelle weiter.
 */
/**
 * Match-MVP: die Krone fällt auf den Kasten und federt einmal nach. `delay` in ms (negativ = schon mittendrin),
 * `size` ist die Schriftgröße der Reihe, damit die Fallhöhe zur Kastengröße passt.
 */
function dropCrown(crown, size, delay) {
  if (!crown?.animate) return;
  crown.animate(
    [
      { opacity: 0, transform: `translate(-50%, ${-size * 1.2}px)` },
      { offset: 0.55, opacity: 1, transform: `translate(-50%, ${size * 0.22}px)` },
      { offset: 0.78, transform: `translate(-50%, ${-size * 0.22}px)` },
      { transform: 'translate(-50%, 0)' },
    ],
    { duration: 650, delay, easing: 'cubic-bezier(.3, 0, .3, 1)', fill: 'backwards' },
  );
}

/** Die wechselnden Stats, ihr Wert und wie er angezeigt wird */
const STAT_FIELDS = [
  ['matches', 'matches', (v) => String(Math.round(v))],
  ['seasonWinRate', 'winRate', (v) => `${Math.round(v)}%`],
  ['kd', 'kd', (v) => v.toFixed(2)],
  ['hsPercent', 'hsPercent', (v) => `${Math.round(v)}%`],
  ['adr', 'adr', (v) => v.toFixed(1)],
];

/** Ende einer neue-Spiel-Animation: Kästen und Zahlen können getrennte Uhren haben (Nachzügler-Stand mitten im Zählen) */
const animEnd = (a) => Math.max(a.startedAt + COUNT_DELAY_MS + a.duration, a.numStartedAt + COUNT_DELAY_MS + a.numDuration);

function animateElo(container, root, style, state, force = false, period = 'alltime', { switched = false, noWait = false } = {}) {
  cancelAnimationFrame(container.__fwRaf);
  const p = state?.player;
  const matches = state?.recentMatches ?? [];
  const sess = state?.session;
  const stats = Object.fromEntries(PERIODS.map((x) => [x, periodValues(state, x)]));
  const now = p && !state.calibration ? { elo: p.elo, level: p.level, today: sess?.eloChange ?? 0, wins: sess?.wins ?? 0, losses: sess?.losses ?? 0, stats } : null;
  // Ein anderer Spieler (z. B. neuer Nickname) ist kein neues Spiel: nichts vergleichen
  if (container.__fwPlayer !== p?.playerId) {
    container.__fwPlayer = p?.playerId;
    container.__fwValues = undefined;
    container.__fwRecent = undefined;
    container.__fwAnim = null;
  }

  let anim = container.__fwAnim;
  const running = !!anim && performance.now() < animEnd(anim);
  // Im Editor ausgeschaltet: eine laufende Animation sofort beenden (das neu gezeichnete Overlay zeigt schon die Endwerte)
  if (style.animateElo === false) {
    container.__fwValues = now;
    container.__fwRecent = matches;
    container.__fwAnim = null;
    return;
  }
  // Eine laufende Animation weiterführen, solange der Zustand derselbe ist; sonst neu entscheiden
  const sameStats = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (anim && (!running || now?.elo !== anim.now?.elo || now?.wins !== anim.now?.wins || now?.losses !== anim.now?.losses || !sameStats(now?.stats, anim.now?.stats) || matches[0]?.matchId !== anim.matchId)) anim = null;
  if (!anim) {
    // Kommt mitten in einer Animation ein neuer Stand (z. B. die Elo eines Spiels erst einen Abruf später),
    // geht es von den gerade gezeigten Werten aus weiter statt zu springen
    // Wartet die Animation desselben Spiels noch (z. B. auf den Stats-Wechsel) und kommt ein Nachzügler-Stand
    // (Elo oder All-Time einen Abruf später), bleibt es dasselbe neue Spiel mit demselben Start
    const old = container.__fwAnim;
    const same = !!old && !!old.matchId && old.matchId === matches[0]?.matchId && running;
    const waiting = same && performance.now() < old.startedAt + COUNT_DELAY_MS;
    const prev = waiting ? old.prev : running && container.__fwShown ? container.__fwShown : container.__fwValues;
    const prevMatches = waiting ? old.prevMatches : container.__fwRecent;
    // Zählt sie schon, laufen Kästen und Krone auf ihrer Uhr weiter; nur die Zahlen zählen von den gezeigten Werten neu
    // Ohne aktuelle Werte (Placements: Elo versteckt) gibt es keine Zahlen, auf die weitergezählt werden könnte
    const carry = same && !waiting && old.newGame && !!now;
    container.__fwValues = now;
    container.__fwRecent = matches;
    container.__fwAnim = null;
    const enabled = force || !reducedMotion();
    const eloChanged = !!now && !!prev && prev.elo !== now.elo;
    // Neues Spiel = ein Match ganz vorn, das vorher nicht in der Reihe war
    const newGame = !!matches[0]?.matchId && Array.isArray(prevMatches) && !prevMatches.some((m) => sameGame(m, matches[0]));
    // Bilanz: nur ein neues Spiel zählt hoch; ein Zurücksetzen oder ein von Hand verschobener Session-Start zeigt einfach den neuen Stand
    const recordUp = (newGame || carry) && !!now && !!prev && prev.wins != null && now.wins + now.losses > prev.wins + prev.losses && now.wins >= prev.wins && now.losses >= prev.losses;
    // Die angezeigten Stats (z. B. Session WR, K/D, Matches) zählen nur bei einem neuen Spiel und nur im selben Zeitraum mit
    const statsUp = (newGame || carry || !!container.__fwCountStats) && !!prev?.stats?.alltime && !!now?.stats && PERIODS.some((x) => STAT_FIELDS.some(([, key]) => prev.stats[x]?.[key] !== now.stats[x]?.[key]));
    if (!enabled || (!eloChanged && !newGame && !recordUp && !statsUp && !carry)) return;
    // Etwas Zeit pro Elo-Punkt, damit kleine Änderungen nicht hetzen und große nicht ewig dauern
    const duration = 1200 + Math.min(eloChanged ? Math.abs(now.elo - prev.elo) : 0, 60) * 15;
    container.__fwShown = { ...prev };
    // Wechseln die Stats (All-Time/Season/Session), bevor die Animation fertig wäre, startet sie erst nach dem Wechsel;
    // bis dahin bleibt alles auf dem alten Stand
    // Gestartet wird erst 1 s, nachdem die neuen Stats fertig eingerollt sind (520 ms + 70 ms Versatz je Feld)
    // Wechselt der Zeitraum gerade jetzt (z. B. das erste Session-Spiel bringt „Session“ dazu), zählt das auch als Wechsel.
    // Ohne wechselnde Stats im Overlay (oder in der Editor-Vorschau) wird nicht gewartet.
    let wait = 0;
    if (!noWait && !waiting && !carry && availablePeriods(style, state).length > 1 && root.querySelector('[data-period]')) {
      const ms = cycleMs(style);
      const since = Date.now() % ms;
      const left = ms - since;
      if (switched || since < SETTLE_MS) wait = SETTLE_MS - (switched ? 0 : since);
      else if (left < COUNT_DELAY_MS + duration + 150) wait = left + SETTLE_MS;
    }
    const startedAt = waiting || carry ? old.startedAt : performance.now() + wait;
    anim = carry
      ? { prev, now, eloChanged, newGame: old.newGame, recordUp: recordUp || old.recordUp, statsUp: statsUp || old.statsUp, prevMatches: old.prevMatches, rowPrev: old.rowPrev,
          matches, matchId: matches[0]?.matchId, duration: old.duration, startedAt, numStartedAt: performance.now() - COUNT_DELAY_MS, numDuration: duration, boxFrom: container.__fwShown?.box ?? 0 }
      : { prev, now, eloChanged, newGame, recordUp, statsUp, prevMatches, rowPrev: prev, matches, matchId: matches[0]?.matchId, duration, startedAt, numStartedAt: startedAt, numDuration: duration, boxFrom: 0 };
    if (carry) container.__fwShown = { ...prev, box: anim.boxFrom };
    container.__fwAnim = anim;
  }

  const { prev, rowPrev, now: target, eloChanged, newGame, recordUp, statsUp, prevMatches, duration, boxFrom } = anim;
  const nodes = Object.fromEntries([...root.querySelectorAll('[data-fw]')].map((n) => [n.dataset.fw, n]));
  // Zahl im neuen Kasten zählt von 0 bis zur Elo-Änderung des Spiels
  const newBox = newGame ? nodes.recent?.children[0] : null;
  const newNum = newBox?.querySelector('span');
  const newTarget = newNum && matches[0].ranked && matches[0].eloChange != null ? Math.abs(matches[0].eloChange) : null;

  const draw = (t) => {
    const k = easeCount(t);
    if (eloChanged) {
      const elo = Math.round(prev.elo + (target.elo - prev.elo) * k);
      const todayNow = Math.round(prev.today + (target.today - prev.today) * k);
      const level = t <= 0 ? prev.level : t >= 1 ? target.level : levelFor(elo);
      const parts = progressParts(level, elo);
      container.__fwShown = { ...container.__fwShown, elo, level, today: todayNow };
      if (nodes.level && nodes.level.dataset.level !== String(level)) {
        nodes.level.dataset.level = String(level);
        nodes.level.replaceChildren(levelBadge(level, Number(nodes.level.dataset.size)));
        if (t > 0 && t < 1) nodes.level.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 420, easing: EASE_COUNT });
      }
      if (nodes.elo) nodes.elo.textContent = `${elo} ELO`;
      if (nodes.today) {
        nodes.today.textContent = signed(todayNow);
        nodes.today.style.color = nodes.today.dataset.fixedColor || (todayNow > 0 ? style.positiveColor : todayNow < 0 ? style.negativeColor : style.textColor);
      }
      if (nodes.bar) nodes.bar.style.width = `${parts.pct * 100}%`;
      if (nodes.down) nodes.down.textContent = parts.down;
      if (nodes.up) nodes.up.textContent = parts.up;
    }
    if (newTarget !== null) {
      const box = boxFrom + (newTarget - boxFrom) * k;
      container.__fwShown = { ...container.__fwShown, box };
      newNum.textContent = String(Math.round(box));
    }
    if (statsUp) {
      // Der gerade sichtbare Zeitraum zählt von seinem alten zu seinem neuen Wert
      const shown = { ...(container.__fwShown?.stats ?? prev.stats) };
      for (const [type, key, format] of STAT_FIELDS) {
        const node = nodes[`stat-${type}`];
        const x = node?.dataset.period;
        const [a, b] = [prev.stats[x]?.[key], target.stats[x]?.[key]];
        if (a == null || b == null) continue;
        shown[x] = { ...shown[x], [key]: a + (b - a) * k };
        node.textContent = format(shown[x][key]);
      }
      container.__fwShown = { ...(container.__fwShown ?? prev), stats: shown };
    }
    if (recordUp) {
      const wins = Math.round(prev.wins + (target.wins - prev.wins) * k);
      const losses = Math.round(prev.losses + (target.losses - prev.losses) * k);
      container.__fwShown = { ...(container.__fwShown ?? prev), wins, losses };
      if (nodes.wins) nodes.wins.textContent = `${wins}W`;
      if (nodes.losses) nodes.losses.textContent = `${losses}L`;
    }
  };
  const progress = () => Math.max(0, Math.min(1, (performance.now() - anim.numStartedAt - COUNT_DELAY_MS) / anim.numDuration));

  // Bis zum Start den alten Stand zeigen (und bei einem Neuzeichnen mittendrin dort weitermachen)
  draw(progress());

  // Negative Verzögerung = die Animation setzt dort ein, wo sie beim Neuzeichnen gerade war
  const timing = { duration, delay: COUNT_DELAY_MS - (performance.now() - anim.startedAt), easing: EASE_COUNT, fill: 'backwards' };
  if (recordUp) {
    // Kurzes Aufleuchten an der Zahl, die sich geändert hat (bei Sieg und Niederlage zugleich an beiden)
    for (const [node, before, after, color] of [[nodes.wins, rowPrev.wins, target.wins, style.positiveColor], [nodes.losses, rowPrev.losses, target.losses, style.negativeColor]]) {
      if (!node || after <= before) continue;
      node.animate(
        [
          { transform: 'scale(1)', textShadow: `0 0 0 ${hexToRgba(color, 0)}` },
          { offset: 0.45, transform: 'scale(1.18)', textShadow: `0 0 12px ${hexToRgba(color, 0.7)}` },
          { transform: 'scale(1)', textShadow: `0 0 0 ${hexToRgba(color, 0)}` },
        ],
        { ...timing, fill: 'none' },
      );
    }
  }
  if (newBox) {
    const row = nodes.recent;
    const slot = Number(row.dataset.slot);
    // Ein Best-of-3 bringt mehrere neue Kästen auf einmal (eine pro Map): alle Kästen vor dem ersten schon bekannten
    const known = matches.findIndex((m) => prevMatches.some((p) => sameGame(p, m)));
    const fresh = Math.max(1, Math.min(known < 0 ? 1 : known, row.children.length));
    for (let j = 0; j < fresh; j++) {
      const box = row.children[j];
      // Die älteste neue Map kommt zuerst, die neueste zuletzt
      const at = { ...timing, delay: timing.delay + (fresh - 1 - j) * STAGGER_MS };
      dropCrown(box.querySelector('[data-crown]'), slot / (RECENT_W + RECENT_GAP), at.delay + duration * 0.55);
      const color = matches[j].result === 'W' ? style.positiveColor : style.negativeColor;
      box.animate(
        [
          { opacity: 0, transform: 'scale(0.4)', boxShadow: `0 0 0 0 ${hexToRgba(color, 0)}` },
          { offset: 0.45, opacity: 1, transform: 'scale(1.1)', boxShadow: `0 0 16px 2px ${hexToRgba(color, 0.55)}` },
          { opacity: 1, transform: 'scale(1)', boxShadow: `0 0 0 0 ${hexToRgba(color, 0)}` },
        ],
        { ...at, fill: 'backwards' },
      );
    }
    // Die bisherigen Kästen rücken um so viele Plätze nach rechts, wie neue dazukommen; die ältesten rücken aus der Reihe und blenden aus
    [...row.children].slice(fresh).forEach((box) => box.animate([{ transform: `translateX(${-slot * fresh}px)` }, { transform: 'translateX(0)' }], timing));
    const count = row.children.length;
    for (let i = count - fresh; i < count; i++) {
      if (i < 0 || !prevMatches[i]) continue;
      // Der Kasten von vorher auf Platz i fällt aus der Reihe
      const ghost = recentBox(prevMatches[i], style, slot / (RECENT_W + RECENT_GAP));
      Object.assign(ghost.style, { position: 'absolute', left: `${slot * i}px`, top: '0' });
      row.appendChild(ghost);
      const gone = ghost.animate(
        [{ opacity: 1, transform: 'translateX(0)' }, { offset: 0.5, opacity: 0, transform: `translateX(${slot * 0.5}px)` }, { opacity: 0, transform: `translateX(${slot * 0.5}px)` }],
        { ...timing, fill: 'both' },
      );
      gone.onfinish = () => ghost.remove();
    }
  }

  // Zahlen und Balken laufen auf ihrer Uhr (sonst dieselbe wie die der Kästen)
  const step = () => {
    const t = progress();
    draw(t);
    if (t < 1) container.__fwRaf = requestAnimationFrame(step);
  };
  container.__fwRaf = requestAnimationFrame(step);
}

const ALLTIME_KEYS = ['matches', 'winRate', 'kd', 'hsPercent', 'adr'];

/**
 * Faceits All-Time-Stats kommen oft erst einen Abruf nach dem Match. Damit sie nicht sichtbar springen, gelten neue
 * All-Time-Werte erst, wenn sie gerade nicht zu sehen sind (die Stats-Reihe zeigt Season oder Session) oder mit einem
 * neuen Spiel (dann zählen sie mit). Wird nur All-Time gezeigt, zählen sie gleich zum neuen Wert.
 */
/** Kästen, deren Match seit dem letzten Zeichnen Match-MVP geworden ist (Kasten war schon da, jetzt mit Krone) */
function lateMvps(container, style, state, force) {
  const recent = state?.recentMatches ?? [];
  const crowned = new Set(recent.filter((m) => m.mvp && m.matchId).map((m) => m.matchId));
  const known = container.__fwMvps;
  const shownBefore = new Set((container.__fwRecent ?? []).map((m) => m.matchId));
  const samePlayer = container.__fwMvpPlayer === state?.player?.playerId;
  container.__fwMvps = crowned;
  container.__fwMvpPlayer = state?.player?.playerId;
  if (!known || !samePlayer || style.animateElo === false || (!force && reducedMotion())) return [];
  const out = [];
  recent.forEach((m, i) => {
    if (crowned.has(m.matchId) && !known.has(m.matchId) && shownBefore.has(m.matchId)) out.push(i);
  });
  return out;
}

function latchAllTime(container, style, state, period) {
  const p = state?.player;
  if (!p) return state;
  const real = Object.fromEntries(ALLTIME_KEYS.map((k) => [k, p[k]]));
  const shown = container.__fwAllTime;
  const recent = state.recentMatches ?? [];
  const before = container.__fwRecent;
  const newGame = !!recent[0]?.matchId && Array.isArray(before) && !before.some((m) => sameGame(m, recent[0]));
  const onlyAllTime = availablePeriods(style, state).length === 1;
  const changed = !!shown && shown.playerId === p.playerId && ALLTIME_KEYS.some((k) => shown[k] !== real[k]);
  container.__fwCountStats = false;
  if (!shown || shown.playerId !== p.playerId || period !== 'alltime' || newGame || onlyAllTime) {
    container.__fwAllTime = { playerId: p.playerId, ...real };
    container.__fwCountStats = onlyAllTime && changed && !newGame;
    return state;
  }
  if (!changed) return state;
  return { ...state, player: { ...p, ...Object.fromEntries(ALLTIME_KEYS.map((k) => [k, shown[k]])) } };
}

/**
 * Zeichnet ein Overlay in `container`.
 * Wechseln die Stats zwischen All-Time, Season und Session, zeichnet sich das Overlay zum Wechsel selbst neu;
 * mit `redraw` übernimmt das stattdessen der Aufrufer (z. B. wenn er danach noch etwas anpasst).
 */
export function renderOverlay(container, overlay, state, options = {}) {
  const { redraw = null } = options;
  const { style } = overlay;
  loadFont(style.fontFamily);

  let period = statsPeriod(style, state);
  // Zählt gerade eine neue-Spiel-Animation, wechseln die Stats erst danach (bei kurzen Wechselzeiten passt sie sonst nicht dazwischen)
  const a = container.__fwAnim;
  const t = performance.now();
  const countingUntil = a && t >= a.startedAt && t < animEnd(a) ? animEnd(a) : 0;
  const hold = !!countingUntil && container.__fwPeriod !== undefined && container.__fwPeriod !== period && availablePeriods(style, state).includes(container.__fwPeriod);
  if (hold) period = container.__fwPeriod;
  // Die Werte, die gerade zu sehen sind (All-Time ggf. noch auf dem alten Stand)
  const shownBefore = container.__fwLastState;
  const realState = state;
  state = latchAllTime(container, style, state, period);
  container.__fwLastState = state;
  const before = container.__fwPeriod;
  const animate = before !== undefined && before !== period && !reducedMotion();
  container.__fwPeriod = period;
  clearTimeout(container.__fwTimer);
  if (availablePeriods(style, state).length > 1) {
    const ms = cycleMs(style);
    const next = hold ? countingUntil - t + 20 : ms - (Date.now() % ms) + 20;
    container.__fwTimer = setTimeout(() => (redraw ? redraw() : renderOverlay(container, overlay, realState, options)), next);
  }
  const rolled = [];

  const root = el('div', {
    position: 'relative',
    width: `${style.width}px`,
    height: `${style.height}px`,
    background: hexToRgba(style.background, style.backgroundOpacity),
    borderRadius: `${style.borderRadius}px`,
    border: style.borderWidth ? `${style.borderWidth}px solid ${style.borderColor}` : 'none',
    boxSizing: 'border-box',
    fontFamily: `'${style.fontFamily}', sans-serif`,
    color: style.textColor,
    overflow: 'hidden',
  });

  for (const widget of overlay.widgets) {
    if (!widget.enabled) continue;
    const content = widgetContent(widget, style, state, period);
    // Die wechselnden Stats (WR, K/D, HS %, ADR, Matches) zählen bei einem neuen Spiel mit; der Zeitraum gehört dazu
    if (content && PERIOD_WIDGETS.has(widget.type)) {
      content.dataset.fw = `stat-${widget.type}`;
      content.dataset.period = period;
    }
    const node = el('div', {
      position: 'absolute',
      left: `${widget.x}px`,
      top: `${widget.y}px`,
      fontSize: `${widget.fontSize}px`,
      lineHeight: 1.1,
      color: widget.color || style.textColor,
      whiteSpace: 'nowrap',
    });
    const labelText = widgetLabel(widget, period);
    let label = null;
    if (widget.showLabel && labelText) {
      label = el('div', { fontSize: '0.6em', color: style.labelColor, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '2px' }, labelText);
      node.appendChild(label);
    }
    const slot = el('div');
    slot.appendChild(content ?? el('div', { opacity: 0.4 }, '–'));
    node.appendChild(slot);
    if (animate && PERIOD_WIDGETS.has(widget.type)) rolled.push({ widget, slot, label });
    root.appendChild(node);
  }

  // Kommt der Match-MVP erst später (Kasten schon da), fällt die Krone trotzdem auf den Kasten statt aufzuploppen
  const lateCrowns = lateMvps(container, style, state, !!options.forceMotion);
  container.replaceChildren(root);
  animateElo(container, root, style, state, !!options.forceMotion, period, { switched: animate, noWait: !!options.noWait });
  // Fällt gerade eine Krone (später gemeldeter MVP), läuft das Fallen nach einem Neuzeichnen an derselben Stelle weiter
  const now = performance.now();
  const recentIds = (state?.recentMatches ?? []).map((m) => m.matchId);
  if (lateCrowns.length) container.__fwCrownDrops = lateCrowns.map((i) => ({ matchId: recentIds[i], at: now }));
  const drops = (container.__fwCrownDrops ?? []).filter((d) => now - d.at < 650);
  container.__fwCrownDrops = drops;
  if (drops.length) {
    const row = root.querySelector('[data-fw="recent"]');
    const size = row ? Number(row.dataset.slot) / (RECENT_W + RECENT_GAP) : 0;
    for (const d of drops) {
      const i = recentIds.indexOf(d.matchId);
      if (i >= 0) dropCrown(row?.children[i]?.querySelector('[data-crown]'), size, d.at - now);
    }
  }
  rolled
    .sort((a, b) => a.widget.x - b.widget.x)
    .forEach(({ widget, slot, label }, i) => {
      const old = widgetContent(widget, style, shownBefore ?? state, before) ?? el('div', { opacity: 0.4 }, '–');
      // Läuft eine neue-Spiel-Animation (oder wartet sie auf diesen Wechsel), rollt der Wert weg, der zu sehen war
      const field = STAT_FIELDS.find(([type]) => type === widget.type);
      const shownStat = field && container.__fwAnim ? container.__fwShown?.stats?.[before]?.[field[1]] : null;
      if (shownStat != null) old.textContent = field[2](shownStat);
      rollIn(slot, old, i, widget.color || style.accentColor);
      const oldLabel = widgetLabel(widget, before);
      if (label && oldLabel !== label.textContent) fadeLabel(label, oldLabel, i);
    });
  return root;
}
