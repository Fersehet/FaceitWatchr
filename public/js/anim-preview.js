// Kleine Vorschau im Editor: zeigt in Endlosschleife, wie ein neues Spiel im Overlay einläuft.
import { renderOverlay, LEVEL_THRESHOLDS } from './render.js';

let current = null;

/** Ohne geladenen Spieler (z. B. noch kein Nickname): Beispieldaten */
function demoState() {
  const match = (id, result, eloChange) => ({ matchId: id, result, eloChange, estimated: false, mvp: false, ranked: true, map: '', finishedAt: '' });
  return {
    player: { nickname: 'Player', avatar: '', avatarFrame: '', level: 7, elo: 1423, matches: 100, wins: 52, winRate: 52, kd: 1.1, hsPercent: 45, adr: 80, recentResults: ['W', 'L', 'W', 'L', 'W'], playerId: 'demo' },
    session: { eloChange: 10, matches: 3, wins: 2, losses: 1, winRate: 67, kd: 1.2, hsPercent: 45, adr: 80, startedAt: '' },
    season: null,
    calibration: null,
    recentMatches: [match('d5', 'W', 25), match('d4', 'L', -24), match('d3', 'W', 26), match('d2', 'L', -25), match('d1', 'W', 24)],
  };
}

const levelFor = (elo) => LEVEL_THRESHOLDS.reduce((level, min, i) => (elo >= min ? i + 1 : level), 1);
const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

/** Der aktuelle Stand des Overlays plus ein Spiel: zufällig Sieg oder Niederlage mit zufälliger Elo-Änderung */
function withOneGame(before) {
  const after = structuredClone(before);
  const win = Math.random() < 0.5;
  const change = (win ? 1 : -1) * randomInt(18, 32);
  const p = after.player;
  p.elo = Math.max(1, p.elo + change);
  p.level = levelFor(p.elo);
  p.matches += 1;
  if (win) p.wins += 1;
  p.winRate = Math.round((p.wins / p.matches) * 100);
  const s = after.session;
  s.eloChange += change;
  s.matches += 1;
  s[win ? 'wins' : 'losses'] += 1;
  s.winRate = Math.round((s.wins / s.matches) * 100);
  // K/D, HS % und ADR der Session bewegen sich mit dem Spiel ein Stück (nach einem Sieg eher nach oben)
  const step = (value, size, digits) => (value == null ? value : Math.max(0, +(value + (win ? 1 : -1) * size * (0.4 + Math.random() * 0.6)).toFixed(digits)));
  s.kd = step(s.kd ?? (win ? 1.1 : 0.9), 0.08, 2);
  s.hsPercent = step(s.hsPercent ?? 45, 3, 0);
  s.adr = step(s.adr ?? 80, 6, 1);
  // Season zählt das Spiel ebenfalls
  const season = after.season;
  if (season) {
    season.matches += 1;
    if (win) season.wins += 1;
    else season.losses = (season.losses ?? 0) + 1;
    season.winRate = Math.round((season.wins / season.matches) * 100);
  }
  const recent = after.recentMatches ?? [];
  // Ab und zu ein MVP-Spiel, damit die Krone in der Vorschau zu sehen ist
  const game = { matchId: `preview-${Date.now()}`, result: win ? 'W' : 'L', eloChange: change, estimated: false, mvp: Math.random() < 0.35, ranked: true, map: '', finishedAt: new Date().toISOString() };
  // Wie im Overlay: die Reihe wächst bis fünf Kästen, danach fällt der älteste heraus
  after.recentMatches = [game, ...recent].slice(0, Math.max(recent.length, Math.min(recent.length + 1, 5)));
  return after;
}

export function hideAnimationPreview() {
  current?.stop();
  current = null;
}

/** Zeigt die Vorschau neben `anchor`. `title` ist die Überschrift, `overlay` das aktuelle Design. */
export function showAnimationPreview(anchor, overlay, state, title) {
  // Schon offen für diese Zeile (z. B. Klick nach dem Darüberfahren): nicht neu starten
  if (current?.anchor === anchor) return;
  hideAnimationPreview();
  if (!overlay) return;
  // Das Design wie eingestellt, die Animation in der Vorschau immer an
  const demo = { ...overlay, style: { ...overlay.style, animateElo: true } };
  // Der Stand des Overlays gerade jetzt. Während der Kalibrierung versteckt das Overlay die Elo: in der Vorschau trotzdem zeigen
  const before = state?.player ? structuredClone({ ...state, calibration: null }) : demoState();
  before.session ??= { startedAt: '', eloChange: 0, matches: 0, wins: 0, losses: 0, winRate: 0, kd: null, hsPercent: null, adr: null };
  before.recentMatches ??= [];
  // Ohne Spiel in der Session gibt es noch keine Session-Stats; käme der Zeitraum mit dem Vorschau-Spiel dazu, würde die
  // Stats-Reihe den Zeitraum wechseln statt zu zählen. Darum in diesem Fall ohne Session-Zeitraum zeigen.
  const periods = demo.style.statsPeriods ?? [];
  if (!before.session.matches && periods.length > 1 && periods.includes('session')) demo.style.statsPeriods = periods.filter((x) => x !== 'session');
  const { width, height } = overlay.style;
  const k = Math.min(1, 300 / width);

  const box = document.createElement('div');
  box.className = 'anim-preview';
  const label = document.createElement('small');
  label.append(title);
  const frame = document.createElement('div');
  frame.style.cssText = `width:${width * k}px;height:${height * k}px;`;
  const stage = document.createElement('div');
  stage.style.cssText = `width:${width}px;height:${height}px;transform:scale(${k});transform-origin:0 0;`;
  frame.append(stage);
  box.append(label, frame);
  document.body.append(box);

  const rect = anchor.getBoundingClientRect();
  // Rechts neben der Zeile; ist dort kein Platz (schmales Fenster), darunter
  const beside = rect.right + 14 + box.offsetWidth + 8 <= innerWidth;
  const top = beside ? rect.top + rect.height / 2 - box.offsetHeight / 2 : rect.bottom + 8;
  box.style.left = `${beside ? rect.right + 14 : Math.max(8, Math.min(rect.left, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(top, innerHeight - box.offsetHeight - 8))}px`;

  let timer = 0;
  const run = () => {
    // Frischer Start ohne „vorher“, sonst würde das Zurücksetzen auf den alten Stand als Verlust animiert
    delete stage.__fwValues;
    delete stage.__fwRecent;
    delete stage.__fwAnim;
    delete stage.__fwAllTime;
    delete stage.__fwLastState;
    renderOverlay(stage, demo, before, { forceMotion: true, noWait: true });
    // Jede Runde ein neues Spiel: mal Sieg, mal Niederlage, mit anderer Elo
    const after = withOneGame(before);
    timer = setTimeout(() => renderOverlay(stage, demo, after, { forceMotion: true, noWait: true }), 900);
  };
  run();
  const loop = setInterval(run, 6500);
  current = {
    anchor,
    stop() {
      clearInterval(loop);
      clearTimeout(timer);
      cancelAnimationFrame(stage.__fwRaf);
      clearTimeout(stage.__fwTimer);
      box.remove();
    },
  };
}
