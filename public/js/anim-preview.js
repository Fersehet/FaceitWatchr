// Kleine Vorschau im Editor: zeigt in Endlosschleife, wie ein neues Spiel im Overlay einläuft.
import { renderOverlay, LEVEL_THRESHOLDS } from './render.js';

let current = null;

/** Zwei Zustände: vor und nach einem gewonnenen Spiel (+26), innerhalb eines Levels, damit der Balken sichtbar wächst. */
function demoStates(player) {
  const base = player ?? { nickname: 'Player', avatar: '', avatarFrame: '', matches: 100, wins: 52, winRate: 52, kd: 1.1, hsPercent: 45, adr: 80, recentResults: ['W', 'L', 'W', 'L', 'W'], playerId: 'demo' };
  const level = Math.min(base.level || 7, 9);
  const min = LEVEL_THRESHOLDS[level - 1];
  const elo = Math.round(min + (LEVEL_THRESHOLDS[level] - min) * 0.4);
  const match = (id, result, eloChange) => ({ matchId: id, result, eloChange, estimated: false, mvp: false, ranked: true, map: '', finishedAt: '' });
  const older = [match('d5', 'W', 25), match('d4', 'L', -24), match('d3', 'W', 26), match('d2', 'L', -25), match('d1', 'W', 24)];
  const make = (gain, today, matches) => ({
    player: { ...base, level, elo: elo + gain },
    session: { eloChange: today, matches: 3, wins: 2, losses: 1, winRate: 67, kd: 1.2, hsPercent: 45, adr: 80, startedAt: '' },
    season: null,
    calibration: null,
    recentMatches: matches,
  });
  return { before: make(0, 10, older), after: make(26, 36, [match('d6', 'W', 26), ...older.slice(0, 4)]) };
}

export function hideAnimationPreview() {
  current?.stop();
  current = null;
}

/** Zeigt die Vorschau neben `anchor`. `title` ist die Überschrift, `overlay` das aktuelle Design. */
export function showAnimationPreview(anchor, overlay, player, title) {
  // Schon offen für diese Zeile (z. B. Klick nach dem Darüberfahren): nicht neu starten
  if (current?.anchor === anchor) return;
  hideAnimationPreview();
  if (!overlay) return;
  // Feste Zeitraum-Anzeige, sonst würde das Wechseln der Stats die Animation unterbrechen; Animation immer an
  const demo = { ...overlay, style: { ...overlay.style, animateElo: true, statsPeriods: ['session'] } };
  const { before, after } = demoStates(player);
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
    renderOverlay(stage, demo, before, { forceMotion: true });
    timer = setTimeout(() => renderOverlay(stage, demo, after, { forceMotion: true }), 900);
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
