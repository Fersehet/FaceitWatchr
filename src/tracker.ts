import { EventEmitter } from 'node:events';
import { LEVEL_THRESHOLDS, levelForElo, roundsOfScore, type MatchMapsUpdate, type MatchResult, type PlayerSnapshot, type RecentMatch, type ScoreboardTeam, type StatsSource } from './faceit/types.ts';
import type { Storage } from './storage/storage.ts';

/** Beginn der aktuellen FACEIT-Season (Season 9), solange im Editor kein eigenes Datum gesetzt ist. */
const DEFAULT_SEASON_START = '2026-12-09';
/**
 * Bekannte Season-Starts bei Faceit (CS2). Faceits Data API meldet den Reset nicht: während der 10 Placement-Matches
 * liefert sie weiter die alte Elo. Ist einer dieser Zeitpunkte vorbei, beginnt die Season dort automatisch
 * (mit Kalibrierung), außer im Editor steht schon ein späteres Datum. Season 10: 9. Dezember 2026, 13:00 MEZ.
 */
const SEASON_STARTS = ['2026-12-09T12:00:00.000Z'];
/** Kurz nach einem bekannten Season-Start: ein Elo-Sprung ist dann die Freigabe nach den Placements, kein neuer Reset */
function nearKnownStart(): boolean {
  const start = SEASON_STARTS.filter((x) => Date.parse(x) <= Date.now()).at(-1);
  return !!start && Date.now() - Date.parse(start) < SAME_SEASON_MS;
}
/** Placement-Matches zu Season-Beginn, während derer Faceit die Elo versteckt */
const PLACEMENTS = 10;
/** Ein Reset so kurz nach einem bekannten Season-Start gehört noch zu dieser Season */
const SAME_SEASON_MS = 14 * 24 * 3600_000;

export interface Session {
  /** Gehört die Session zu einem anderen Spieler (z. B. Demo → echter Account), wird neu gestartet. */
  playerId?: string;
  startedAt: string;
  startElo: number;
  startMatches: number;
  startWins: number;
  /** Von Hand gesetzt: läuft nicht nach 12 Stunden ab, sondern bis „Session neu starten“ */
  custom?: boolean;
}

export interface SessionStats {
  startedAt: string;
  eloChange: number;
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  /** Aus den eigenen gespeicherten Matches der Session, null ohne Match */
  kd: number | null;
  hsPercent: number | null;
  adr: number | null;
}

export interface SeasonStats {
  start: string;
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  /** K/D, HS % und ADR der Season-Matches (laut Faceit, sonst aus gespeicherten Matches), null = unbekannt */
  kd: number | null;
  hsPercent: number | null;
  adr: number | null;
  /** true = K/D, HS % und ADR kommen von Faceit (alle Season-Matches) */
  statsFromFaceit: boolean;
}

/** Ein Punkt im Elo-Verlauf: Stand nach dem Match (der erste Punkt ist der Stand davor, ohne Match). */
export interface EloChartPoint {
  matchId: string;
  finishedAt: string;
  result: 'W' | 'L' | null;
  map: string;
  elo: number;
  change: number;
  /** Elo-Änderung geschätzt statt gemessen oder eingetragen */
  estimated: boolean;
  /** false = Match ohne Elo (Hub, Turnier, …), change ist dann 0 */
  ranked: boolean;
  /** Elo versteckt (Placement vor der Freigabe oder im Editor auf „-“): change 0, zählt nicht in den Ø pro Match */
  hidden?: boolean;
}

/** Matches ohne Elo (Hubs, Turniere, Ligen, Customs) zählen überall mit, ändern aber die Elo nicht. Alte Matches ohne Angabe = mit Elo. */
const isRanked = (m: { ranked?: boolean }) => m.ranked !== false;

/** Auswertung für den Statistik-Tab im Editor aus allen gespeicherten Faceit-Matches (auch ohne Elo). */
export interface StatsOverview {
  elo: number;
  level: number;
  /** Nächstes Level und fehlende Elo, null auf Level 10 */
  nextLevel: { level: number; elo: number; missing: number } | null;
  /** Ältester Punkt zuerst */
  history: EloChartPoint[];
  matches: number;
  change: number;
  peak: number;
  low: number;
  /** Matches im Verlauf, die Elo gebracht oder gekostet haben (ohne Hubs, Turniere, …) */
  eloMatches: number;
  /** Ø Elo-Änderung pro Match, nur über Matches mit Elo; 0-Elo-Matches verfälschen den Schnitt nicht */
  avgPerMatch: number;
  season:
    | (SeasonStats & {
        /** Elo-Änderung seit dem ersten gespeicherten Stand in der Season, null = noch keiner */
        eloChange: number | null;
        /** Ab hier gibt es eigene Daten (erster Stand in der Season), z. B. später als der Season-Start */
        trackedSince: string | null;
        /** Gespeicherte Matches in der Season, Grundlage für K/D und beste Map */
        trackedMatches: number;
        kd: number | null;
        bestMap: string | null;
      })
    | null;
}

export interface LiveState {
  demo: boolean;
  nickname: string;
  /** Datum (YYYY-MM-DD) des Season-Starts, leer = nicht gesetzt */
  seasonStart: string;
  /** Eigene Rahmen-URL, überschreibt den von Faceit gelesenen Rahmen */
  avatarFrameOverride: string;
  player: PlayerSnapshot | null;
  session: SessionStats | null;
  season: SeasonStats | null;
  /** Kalibrierung nach einem Elo-Reset (die ersten 10 Matchmaking-Matches, Elo bei Faceit versteckt): Bilanz nur dieser Matches, sonst null */
  calibration: { wins: number; losses: number } | null;
  /** Die letzten Matches mit Elo-Änderung, neuestes zuerst */
  recentMatches: RecentMatch[];
  error: string | null;
  updatedAt: string | null;
}

/** So lange nach einem Match wird Faceits Profil-Elo, die noch auf dem Stand davor ist, als verspätet behandelt. */
const PROFILE_LAG_MS = 30 * 60 * 1000;

/** Beginn des heutigen Tages um 0 Uhr in der Zeitzone des Servers (im Docker-Container mit TZ einstellbar). */
const startOfToday = () => new Date().setHours(0, 0, 0, 0);

/** Wurde in den letzten 2 Stunden ein Match aufgezeichnet, wartet der Reset um 0 Uhr (wer über Mitternacht spielt, behält die Session). */
const IDLE_BEFORE_RESET_MS = 2 * 60 * 60 * 1000;

/** So viele Abrufe wird auf die Elo-Änderung eines neuen Matches gewartet. */
const ELO_WAIT_POLLS = 3;
/**
 * Ein neues Match ändert das Overlay erst, wenn alles dazu da ist (Elo, Faceits Profilwerte, Season-Stats mit diesem Match),
 * dann alles auf einmal. Liefert Faceit etwas so lange nicht, wird nach so vielen Abrufen mit dem gezeigt, was da ist.
 */
const HOLD_MAX_POLLS = 5;

/** Schlägt das Nachschlagen der Elo bei Faceit fehl, wird es frühestens nach 5 Minuten wiederholt. */
const ELO_RETRY_MS = 5 * 60 * 1000;

/** Abstand zwischen zwei nachgeladenen Scoreboards (ein Faceit-Abruf pro Schritt) */
const BACKFILL_MS = 4000;
/** Pause des Nachladens nach einem Fehler von Faceit */
const BACKFILL_PAUSE_MS = 5 * 60_000;
/** So oft ohne Scoreboard von Faceit, dann wird das Match nicht mehr nachgeladen */
const BACKFILL_MAX_MISSES = 3;

/**
 * Ein Match als Spiele für „Letzte Matches“: ein Best-of-3 wird zu einer Box pro Map (neueste zuerst),
 * jede mit dem Ergebnis der Map und der Krone, wenn man auf dieser Map die meisten Kills hatte. Die ID bekommt
 * die Map-Nummer angehängt, damit jede Box ihre eigene bleibt. Ligen haben keine Elo, die Änderung ist 0.
 */
function gamesOf(m: MatchResult): MatchResult[] {
  if (!m.maps || m.maps.length < 2) return [m];
  return m.maps
    .map((one, i) => {
      const kills = one.scoreboard?.flatMap((t) => t.players) ?? [];
      const mine = kills.find((p) => p.playerId === m.playerId);
      return {
        ...m, matchId: `${m.matchId}#${i + 1}`, result: one.result, map: one.map,
        matchMvp: mine ? kills.every((p) => p.kills <= mine.kills) : false,
        // Elo-Änderung nur einmal (bei der letzten Map), sonst zählte sie pro Map
        eloChange: m.ranked === false || i < m.maps!.length - 1 ? 0 : m.eloChange,
        eloEstimated: m.ranked === false || i < m.maps!.length - 1 ? false : m.eloEstimated,
      };
    })
    .reverse();
}

/** Endstand einer Serie (gewonnene Maps, z. B. "2 / 1"), nicht von Runden */
function isSeriesScore(score: string): boolean {
  const parts = score.split('/').map((x) => Number.parseInt(x.trim(), 10));
  return parts.length === 2 && parts.every((x) => x >= 0 && x <= 3);
}

/** Die Maps eines Matches als einzelne Spiele: ein Best-of-3 sind 2 oder 3, jedes andere Match eins */
function singleMaps(m: MatchResult): Pick<MatchResult, 'result'>[] {
  return m.maps && m.maps.length > 1 ? m.maps : [m];
}

/** Match ohne Elo (Liga, Turnier, Hub), gespeichert bevor alle Maps gelesen wurden: kann ein Best-of-3 sein, von dem nur Map 1 da ist */
function needsMaps(m: MatchResult): boolean {
  return m.ranked === false && m.mapCount === undefined;
}

/** Rating des eigenen Spielers aus dem Scoreboard am Match merken, damit die Match-Liste es ohne Scoreboard zeigt */
function withRating(m: MatchResult): MatchResult {
  m.rating = m.scoreboard?.flatMap((t) => t.players).find((p) => p.playerId === m.playerId)?.rating ?? m.rating ?? null;
  return m;
}

/** Fragt Faceit regelmäßig ab, speichert neue Stände und verteilt den Live-Zustand an alle Overlays. */
export class Tracker extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  state: LiveState;

  constructor(
    private readonly source: StatsSource,
    private readonly storage: Storage,
    private readonly intervalSeconds: number,
    defaultNickname: string,
  ) {
    super();
    // Demo-Daten beginnen bei jedem Start neu, eine alte Session passt dann nicht mehr dazu
    if (source.demo) storage.setSetting('session', '');
    this.state = {
      demo: source.demo,
      nickname: storage.getSetting('nickname') ?? defaultNickname,
      seasonStart: storage.getSetting('seasonStart') ?? DEFAULT_SEASON_START,
      avatarFrameOverride: storage.getSetting('avatarFrameUrl') ?? '',
      player: null,
      session: null,
      season: null,
      calibration: null,
      recentMatches: [],
      error: null,
      updatedAt: null,
    };
  }

  start() {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.intervalSeconds * 1000);
    this.backfillTimer = setInterval(() => void this.backfillStep(), BACKFILL_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.backfillTimer) clearInterval(this.backfillTimer);
    this.timer = null;
    this.backfillTimer = null;
  }

  async setNickname(nickname: string) {
    this.state.nickname = nickname.trim();
    this.storage.setSetting('nickname', this.state.nickname);
    this.storage.setSetting('session', '');
    this.state.player = null;
    this.state.session = null;
    this.state.season = this.seasonLive = null;
    this.state.recentMatches = [];
    this.hold = null;
    this.freshIds = [];
    // Wartende Matches gehören zum alten Spieler und dürfen nicht die Elo des neuen bekommen
    this.pending = [];
    // Nachladen der Scoreboards für den neuen Spieler gleich neu beginnen
    this.backfillQueue = [];
    this.backfillCheckedAt = 0;
    await this.poll();
  }

  async setSeasonStart(start: string) {
    this.state.seasonStart = start;
    this.storage.setSetting('seasonStart', start);
    this.state.season = this.seasonLive = null;
    if (this.hold) this.hold.shown.season = null;
    await this.poll();
  }

  async setAvatarFrameOverride(url: string) {
    this.state.avatarFrameOverride = url;
    this.storage.setSetting('avatarFrameUrl', url);
    await this.poll();
  }

  /** Der Rahmen ändert sich selten, daher höchstens stündlich bei Faceit nachsehen. */
  private frame = { playerId: '', url: '', checkedAt: 0 };

  private async avatarFrame(playerId: string): Promise<string> {
    if (this.state.avatarFrameOverride) return this.state.avatarFrameOverride;
    if (this.frame.playerId !== playerId || Date.now() - this.frame.checkedAt > 60 * 60 * 1000) {
      this.frame = { playerId, url: await this.source.fetchAvatarFrame(playerId), checkedAt: Date.now() };
    }
    return this.frame.url;
  }

  resetSession() {
    this.releaseHold();
    if (this.state.player) {
      this.saveSession(this.newSession(this.state.player));
      this.state.session = this.sessionStats(this.state.player);
    }
    this.emit('state', this.state);
  }

  /**
   * Session von Hand auf einen Zeitpunkt in der Vergangenheit setzen (z. B. wenn der Abend schon läuft).
   * Die Start-Elo ist die Elo vor dem ältesten Match seit dann; ohne Elo bei Faceit-Matches dient die Summe der Änderungen.
   */
  setSessionStart(startedAt: string) {
    this.releaseHold();
    const player = this.state.player;
    if (!player) throw new Error('Noch kein Spieler geladen');
    const at = Date.parse(startedAt);
    if (Number.isNaN(at) || at > Date.now()) throw new Error('errSessionStart');
    const iso = new Date(at).toISOString();
    const played = this.sessionMatches(player.playerId, iso, 5000).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
    const ranked = played.filter(isRanked);
    const oldest = ranked[0];
    const startElo =
      oldest?.eloBefore != null ? oldest.eloBefore : player.elo - ranked.reduce((sum, m) => sum + (m.eloChange ?? 0), 0);
    this.saveSession({
      playerId: player.playerId,
      startedAt: iso,
      startElo,
      startMatches: Math.max(0, player.matches - played.flatMap(singleMaps).length),
      startWins: player.wins - played.flatMap(singleMaps).filter((m) => m.result === 'W').length,
      custom: true,
    });
    this.state.session = this.sessionStats(player);
    this.emit('state', this.state);
  }

  async poll() {
    if (!this.state.nickname && !this.source.demo) {
      this.state.error = 'errNoNickname';
      this.emit('state', this.state);
      return;
    }
    // Was das Overlay gerade zeigt: bleibt stehen, solange zu einem neuen Match noch etwas fehlt
    const shown = this.visible();
    try {
      const player = await this.source.fetchPlayer(this.state.nickname);
      // Hängt Faceits Profil noch hinterher, gilt schon hier die bekannte Elo: für den Verlauf und als Elo vor dem nächsten Match
      this.useNewestElo(player);
      player.avatarFrame = await this.avatarFrame(player.playerId);
      const previous = this.storage.latestSnapshot(player.playerId);
      this.storage.saveSnapshot(player);
      this.applyKnownSeason(player.playerId);
      const newRanked = await this.recordNewMatches(previous, player);
      // Nach den Placements zeigt Faceit die neue Elo: die Änderung auf die 10 Matches verteilen (kein neuer Season-Reset)
      // Solange Placements offen sind, ist ein Elo-Sprung ihre Auflösung, kein neuer Reset
      if (!this.settlePlacements(player) && !this.placementsOpen() && !nearKnownStart()) this.detectSeasonReset(previous, player, newRanked);
      // Vor den Kästen: räumt Elo-Werte von Placements weg, solange Faceit die Elo versteckt
      this.state.calibration = this.calibration(player.playerId);
      this.state.recentMatches = await this.recentMatches(player);
      this.useNewestElo(player);
      this.state.player = player;
      this.state.session = this.sessionStats(player);
      await this.updateSeason(player);
      this.state.calibration = this.calibration(player.playerId);
      this.state.error = null;
      this.holdUntilComplete(previous, player, shown);
    } catch (err) {
      this.state.error = err instanceof Error ? err.message : String(err);
      // Abbruch mitten im Abruf: nicht halb neu, halb alt zeigen
      const keep = this.hold?.shown ?? (this.freshIds.length ? shown : null);
      if (keep) Object.assign(this.state, structuredClone(keep));
    }
    this.state.updatedAt = new Date().toISOString();
    this.emit('state', this.state);
  }

  /** Neues Match, zu dem noch nicht alles da ist: was vorher gezeigt wurde und worauf gewartet wird */
  private hold: { shown: ReturnType<Tracker['visible']>; ids: string[]; ranked: boolean; baseMatches: number; polls: number } | null = null;
  /** IDs neuer Matches dieses Abrufs (von recordNewMatches) */
  private freshIds: { id: string; ranked: boolean; finishedAt: string }[] = [];
  /** Season-Stats von Faceit, auch während das Overlay noch den alten Stand zeigt */
  private seasonLive: SeasonStats | null = null;
  private seasonStatIds: string[] | undefined;
  /** Echter Stand, solange das Overlay noch den alten zeigt */
  private live: ReturnType<Tracker['visible']> | null = null;

  /** Die Teile des Zustands, die das Overlay zeigt (Kopie) */
  private visible() {
    const { player, recentMatches, session, season, calibration } = this.state;
    return structuredClone({ player, recentMatches, session, season, calibration });
  }

  /**
   * Kam ein neues Match dazu, bleibt das Overlay auf dem alten Stand, bis alles da ist: keine wartende Elo mehr,
   * Faceits Profil zählt das Match mit, die Season-Stats von Faceit enthalten es. Dann wird alles zusammen gezeigt.
   */
  private holdUntilComplete(previous: PlayerSnapshot | null, player: PlayerSnapshot, shown: ReturnType<Tracker['visible']>) {
    if (previous && this.freshIds.length && shown.player?.playerId === player.playerId) {
      if (!this.hold) this.hold = { shown, ids: [], ranked: false, baseMatches: previous.matches, polls: 0 };
      this.hold.ids.push(...this.freshIds.map((f) => f.id));
      this.hold.ranked ||= this.freshIds.some((f) => f.ranked);
    }
    this.freshIds = [];
    if (!this.hold) return;
    this.hold.polls += 1;
    const ready =
      !this.pending.length &&
      // Faceits Profil (All-Time) hat das Matchmaking-Match schon mitgezählt
      (!this.hold.ranked || player.matches !== this.hold.baseMatches) &&
      // Faceits Season-Stats enthalten die neuen Matches (unbekannt = nicht warten)
      !this.missingSeasonStats().length;
    if (ready || this.hold.polls >= HOLD_MAX_POLLS) {
      this.hold = null;
      this.live = null;
      return;
    }
    this.live = this.visible();
    Object.assign(this.state, structuredClone(this.hold.shown));
  }

  /** Neue Matchmaking-Matches dieser Season, die in Faceits Season-Stats noch fehlen (unbekannt = keine) */
  private missingSeasonStats(): string[] {
    const start = this.state.seasonStart;
    if (!this.hold || !this.seasonStatIds || !start) return [];
    return this.hold.ids.filter((id) => {
      const m = this.storage.getMatch(id) ?? this.pending.find((p) => p.match.matchId === id)?.match;
      return !!m && isRanked(m) && m.finishedAt.slice(0, 10) >= start && !this.seasonStatIds!.includes(id);
    });
  }

  /** Wartendes Overlay sofort auf den echten Stand bringen (z. B. wenn im Editor etwas geändert wird) */
  private releaseHold() {
    if (!this.hold) return;
    if (this.live) Object.assign(this.state, this.live);
    this.hold = null;
    this.live = null;
  }

  private sessionStats(player: PlayerSnapshot): SessionStats {
    let session = this.loadSession();
    // Eine automatische Session endet um 0 Uhr, sobald 2 Stunden lang kein Match aufgezeichnet wurde;
    // eine von Hand gesetzte läuft bis „Session neu starten“
    const expired =
      session &&
      !session.custom &&
      Date.parse(session.startedAt) < startOfToday() &&
      !this.sessionMatches(player.playerId, new Date(Date.now() - IDLE_BEFORE_RESET_MS).toISOString(), 1, true).length;
    // Weniger Matches als beim Start (z. B. Demo-Neustart oder anderer Spieler) = neue Session
    if (!session || expired || session.playerId !== player.playerId || player.matches < session.startMatches) {
      session = this.newSession(player);
      this.saveSession(session);
    }
    // Heute zählt jede Map eines Best-of-3 als eigenes Spiel (2:1 = 2 Siege, 1 Niederlage)
    const played = this.sessionMatches(player.playerId, session.startedAt).flatMap(singleMaps);
    const matches = played.length;
    const wins = played.filter((m) => m.result === 'W').length;
    return {
      startedAt: session.startedAt,
      eloChange: player.elo - session.startElo,
      matches,
      wins,
      losses: matches - wins,
      winRate: matches ? Math.round((wins / matches) * 100) : 0,
      ...this.savedAverages(player.playerId, session.startedAt),
    };
  }

  /** Alle gespeicherten Faceit-Matches seit `since` (Matchmaking, Hubs, Turniere, …) */
  private sessionMatches(playerId: string, since: string, limit = 200, withPending = false): MatchResult[] {
    // Ein Match, das noch auf seine Elo wartet, zählt erst mit, wenn es veröffentlicht ist: so ändern sich Bilanz, Elo,
    // „Elo heute“ und die letzten Matches im selben Moment
    const pending = withPending ? this.pending.map((p) => p.match) : [];
    return [...this.storage.listMatches(playerId, limit), ...pending].filter((m) => m.finishedAt >= since);
  }

  /**
   * Elo-Verlauf der letzten `count` Matches und Kennzahlen der Season für den Statistik-Tab.
   * Der Verlauf wird vom aktuellen Elo-Stand rückwärts über die Elo-Änderungen der Matches berechnet;
   * fehlt eine Änderung, wird sie wie bei "Letzte Matches" geschätzt.
   */
  overview(count: number): StatsOverview | null {
    // Die Stats-Seite rechnet mit dem echten Stand, auch wenn das Overlay noch auf ein Match wartet
    const player = this.hold ? this.live?.player ?? null : this.state.player;
    if (!player) return null;
    const typical = this.typicalElo(player.playerId);
    const points: EloChartPoint[] = [];
    let elo = player.elo;
    // Ein Best-of-3 bekommt einen Punkt pro Map (wie die Kästen „Letzte Matches“)
    for (const m of this.storage.listMatches(player.playerId, count).flatMap(gamesOf).slice(0, count)) {
      const ranked = isRanked(m);
      const hidden = (!!m.placement || !!m.eloHidden) && m.eloChange === null;
      const change = ranked && !hidden ? (m.eloChange ?? (m.result === 'W' ? typical : -typical)) : 0;
      points.unshift({ matchId: m.matchId, finishedAt: m.finishedAt, result: m.result, map: m.map, elo, change, estimated: ranked && !hidden && (m.eloChange === null || !!m.eloEstimated), ranked, ...(hidden ? { hidden } : {}) });
      elo -= change;
    }
    points.unshift({ matchId: '', finishedAt: '', result: null, map: '', elo, change: 0, estimated: false, ranked: true });
    const matches = points.length - 1;
    // Ø Elo pro Match nur über Matches mit Elo: ohne Hub/Liga und ohne versteckte (Placements ohne Elo)
    const eloMatches = points.filter((p) => p.result && p.ranked && !p.hidden).length;
    const change = player.elo - elo;
    const values = points.map((p) => p.elo);
    const next = LEVEL_THRESHOLDS.find((min) => min > player.elo);

    // Season: Siege/Niederlagen zählt Faceit (alle Matches seit Season-Start, auch ohne Elo),
    // Elo, K/D und beste Map kommen aus den eigenen gespeicherten Daten seit Season-Start
    let season: StatsOverview['season'] = null;
    if (this.state.season) {
      const since = new Date(this.state.season.start).toISOString();
      const first = this.storage.eloHistory(player.playerId, since)[0];
      const played = this.sessionMatches(player.playerId, since, 5000);
      const kills = played.reduce((sum, m) => sum + m.kills, 0);
      const deaths = played.reduce((sum, m) => sum + m.deaths, 0);
      // Beste Map: höchste Bilanz (Siege minus Niederlagen), bei Gleichstand mehr Siege; ohne Sieg keine
      const maps = new Map<string, { wins: number; losses: number }>();
      // Bei mehreren Maps (Best-of-3 in Ligen) zählt jede Map mit ihrem eigenen Ergebnis
      for (const one of played.flatMap((m): { map: string; result: 'W' | 'L' }[] => (m.maps?.length ? m.maps : [m]))) {
        if (!one.map) continue;
        const r = maps.get(one.map) ?? { wins: 0, losses: 0 };
        r[one.result === 'W' ? 'wins' : 'losses'] += 1;
        maps.set(one.map, r);
      }
      const best = [...maps].filter(([, r]) => r.wins > 0).sort(([, a], [, b]) => b.wins - b.losses - (a.wins - a.losses) || b.wins - a.wins)[0];
      season = {
        ...this.state.season,
        eloChange: first ? player.elo - first.elo : null,
        trackedSince: first?.takenAt ?? null,
        // Spiele wie in Session und Season: jede Map eines Best-of-3 einzeln
        trackedMatches: played.flatMap(singleMaps).length,
        // Gleiche K/D wie im Overlay; nur ohne Season-Wert die eigene Rechnung
        kd: this.state.season.kd ?? (played.length ? Math.round((kills / Math.max(1, deaths)) * 100) / 100 : null),
        bestMap: best ? best[0] : null,
      };
    }

    return {
      elo: player.elo,
      level: player.level,
      nextLevel: next === undefined ? null : { level: LEVEL_THRESHOLDS.indexOf(next) + 1, elo: next, missing: next - player.elo },
      history: points,
      matches,
      change,
      peak: Math.max(...values),
      low: Math.min(...values),
      eloMatches,
      avgPerMatch: eloMatches ? Math.round((change / eloMatches) * 10) / 10 : 0,
      season,
    };
  }

  /** Neue Matches, deren Elo-Änderung Faceit noch nicht geliefert hat. */
  private pending: { match: MatchResult; polls: number; batch: MatchResult[] }[] = [];

  /**
   * Erkennt neue Matches, speichert sie und meldet sie per "match"-Event (Editor, Overlay).
   * Gemeldet wird erst, wenn die Elo-Änderung bekannt ist, spätestens nach ELO_WAIT_POLLS Abrufen (dann eloChange = null).
   * Beim allerersten Abruf werden die letzten Matches nur still gespeichert.
   */
  /** Gibt die Zahl neuer Matchmaking-Matches zurück, -1 wenn der Abruf fehlschlug. */
  private async recordNewMatches(previous: PlayerSnapshot | null, player: PlayerSnapshot): Promise<number> {
    let newRanked = 0;
    try {
      // Bei jedem Abruf nachsehen: Matches ohne Elo (Hubs, Turniere, …) ändern weder Elo noch sicher die Match-Zahl
      const isKnown = (id: string) => this.storage.hasMatch(id) || this.pending.some((p) => p.match.matchId === id);
      const fresh = (await this.source.fetchRecentMatches(player.playerId, 5, isKnown)).reverse();
      const newestRanked = fresh.filter(isRanked).at(-1);
      const batch: MatchResult[] = [];
      for (const d of fresh) {
        // Laufen zwei Abrufe gleichzeitig (Timer und „Jetzt aktualisieren“), hat der andere das Match evtl. schon erfasst
        if (isKnown(d.matchId)) continue;
        if (isRanked(d)) newRanked++;
        this.freshIds.push({ id: d.matchId, ranked: isRanked(d), finishedAt: d.finishedAt });
        const match: MatchResult = { ...d, avatar: player.avatar, avatarFrame: player.avatarFrame, eloBefore: null, eloAfter: null, eloChange: null, level: player.level };
        if (isRanked(d) && this.isPlacement(player.playerId, d.finishedAt, player.elo)) {
          // Placement: Faceit versteckt die Elo, warten bringt nichts. Sofort zeigen, die Elo kommt nach dem zehnten
          match.placement = true;
          this.publish(match, !!previous);
        } else if (!isRanked(d)) {
          // Ohne Elo steht die Änderung sofort fest: 0
          match.eloChange = 0;
          this.publish(match, !!previous);
        } else if (!previous || d !== newestRanked) {
          // Erster Start oder ältere von mehreren neuen Matches: Elo wird später gemeinsam geschätzt
          if (previous) batch.push(match);
          this.publish(match, !!previous);
        } else {
          // Bei mehreren neuen Matches gilt die Elo vor dem ältesten davon
          match.eloBefore = batch.length ? previous.elo : (this.eloBefore(player.playerId, match.finishedAt) ?? previous.elo);
          this.pending.push({ match, polls: 0, batch });
        }
      }
    } catch (err) {
      newRanked = -1;
      console.error('Match-Details konnten nicht geladen werden:', err instanceof Error ? err.message : err);
    }

    // Faceits Profil zeigt die neue Elo oft erst Minuten später als der Elo-Verlauf: wartet ein Match, auch dort nachsehen
    const history = this.pending.some((p) => p.match.eloBefore !== null && player.elo === p.match.eloBefore) && this.source.fetchEloHistory
      ? await this.source.fetchEloHistory(player.playerId, 5).catch(() => [])
      : [];
    for (const p of [...this.pending]) {
      const fromHistory = history[0]?.matchId === p.match.matchId ? history[0] : null;
      if (fromHistory && p.match.eloBefore !== null && player.elo === p.match.eloBefore && fromHistory.elo !== player.elo) {
        player.elo = fromHistory.elo;
        player.level = levelForElo(fromHistory.elo);
      }
      const known = p.match.eloBefore !== null && player.elo !== p.match.eloBefore;
      p.polls += 1;
      if (!known && p.polls < ELO_WAIT_POLLS) continue;
      if (known && p.batch.length) {
        // Mehrere Matches zwischen zwei Abrufen: Gesamtänderung auf die Matches aufteilen (geschätzt)
        p.match.eloAfter = player.elo;
        this.splitElo([...p.batch, p.match], player.elo - p.match.eloBefore!, player.playerId);
        p.batch.forEach((m) => this.storage.saveMatch(m));
      } else if (known) {
        p.match.eloAfter = player.elo;
        p.match.eloChange = player.elo - p.match.eloBefore!;
      } else {
        p.match.eloBefore = null;
      }
      p.match.level = player.level;
      this.pending = this.pending.filter((x) => x !== p);
      this.publish(p.match, true);
    }
    return newRanked;
  }

  /** Matches, bei denen die MVP-Abfrage schon einmal fehlgeschlagen ist (nicht bei jedem Abruf erneut fragen). */
  private mvpTried = new Set<string>();

  /** Ältere gespeicherte Matches kennen den Match-MVP noch nicht: einmalig bei Faceit nachsehen und speichern. */
  private async fillMatchMvp(matches: MatchResult[]) {
    if (!this.source.fetchMatchMvp) return;
    for (const m of matches) {
      // Bei mehreren Maps hat jede Map-Box ihre eigene Krone aus dem Scoreboard der Map
      if (m.matchMvp !== undefined || (m.maps?.length ?? 0) > 1 || this.mvpTried.has(m.matchId)) continue;
      this.mvpTried.add(m.matchId);
      try {
        const mvp = await this.source.fetchMatchMvp(m.matchId, m.playerId);
        if (mvp === null) continue;
        // Frisch lesen und nur den MVP ändern, damit inzwischen Gespeichertes (z. B. Scoreboard) erhalten bleibt
        const fresh = this.storage.getMatch(m.matchId) ?? m;
        fresh.matchMvp = m.matchMvp = mvp;
        this.storage.saveMatch(fresh);
      } catch (err) {
        console.error('Match-MVP konnte nicht geladen werden:', err instanceof Error ? err.message : err);
      }
    }
  }

  /** Durchschnittliche Elo-Änderung der gemessenen Matches, als Schätzwert für Matches ohne Elo. */
  private typicalElo(playerId: string): number {
    const exact = this.storage.listMatches(playerId, 20).filter((m) => isRanked(m) && m.eloChange !== null && !m.eloEstimated);
    if (!exact.length) return 25;
    const avg = exact.reduce((sum, m) => sum + Math.abs(m.eloChange!), 0) / exact.length;
    // Ausreißer (z. B. Elo-Korrekturen von Faceit) sollen die Schätzung nicht verzerren
    return Math.round(Math.min(40, Math.max(15, avg)));
  }

  /** Verteilt `total` so auf die Matches, dass Siege gleich viel bringen wie Niederlagen kosten. */
  private splitElo(matches: MatchResult[], total: number, playerId: string) {
    const wins = matches.filter((m) => m.result === 'W').length;
    const losses = matches.length - wins;
    let per = wins !== losses ? total / (wins - losses) : NaN;
    if (!(per >= 5 && per <= 50)) per = this.typicalElo(playerId);
    for (const m of matches) {
      m.eloChange = Math.round(m.result === 'W' ? per : -per);
      m.eloEstimated = true;
    }
    // Rundungsrest dem neuesten Match geben, solange das Vorzeichen stimmt
    const newest = matches[matches.length - 1];
    const adjusted = newest.eloChange! + total - matches.reduce((sum, m) => sum + m.eloChange!, 0);
    if (Math.sign(adjusted) === Math.sign(newest.eloChange!) && Math.abs(adjusted) <= 60) newest.eloChange = adjusted;
  }

  /** Elo-Änderung eines Matches von Hand setzen (Betrag; Vorzeichen kommt vom Ergebnis). null = wieder schätzen. */
  /** amount: Betrag, null = wieder schätzen, '-' = keine Elo zeigen (–) */
  async setMatchElo(matchId: string, amount: number | null | '-') {
    this.releaseHold();
    const player = this.state.player;
    if (!player) throw new Error('Noch kein Spieler geladen');
    const match = this.storage.listMatches(player.playerId, 50).find((m) => m.matchId === matchId);
    if (!match) throw new Error('Match nicht gefunden');
    match.eloChange = amount === null || amount === '-' ? null : match.result === 'W' ? Math.abs(amount) : -Math.abs(amount);
    match.eloHidden = amount === '-' || undefined;
    match.eloManual = typeof amount === 'number' || undefined;
    // Wer bei einem Match ohne Elo einen Wert einträgt, korrigiert die Erkennung: dann zählt es als Match mit Elo
    if (typeof amount === 'number' && amount) match.ranked = true;
    match.eloEstimated = false;
    this.storage.saveMatch(match);
    this.state.recentMatches = await this.recentMatches(player);
    this.emit('state', this.state);
  }

  /**
   * Scoreboard eines gespeicherten Matches. Ältere Matches haben noch keins: dann einmal bei Faceit nachladen
   * und mit dem Match speichern. null = Match unbekannt oder Faceit liefert keins.
   */
  async scoreboard(matchId: string) {
    const match = this.storage.getMatch(matchId);
    if (!match) return null;
    if (match.scoreboard?.length && !needsMaps(match)) {
      // Ältere Versionen haben das Scoreboard ohne das Rating am Match gespeichert
      if (match.rating === undefined) this.storage.saveMatch(withRating(match));
      return match.scoreboard;
    }
    const miss = this.boardMisses.get(matchId);
    // Ohne Erfolg erst nach 10 Minuten wieder bei Faceit fragen
    if (miss && Date.now() - miss.at < 10 * 60_000) return match.scoreboard?.length ? match.scoreboard : null;
    // Gleiches Match wird schon abgefragt (Hintergrund und Klick gleichzeitig): auf dieselbe Antwort warten
    const running = this.boardLoads.get(matchId);
    if (running) return running;
    const load = (async () => {
      let teams: ScoreboardTeam[] | null = null;
      let update: MatchMapsUpdate | null = null;
      try {
        // Ältere Liga-Matches (ohne Elo) können mehrere Maps haben, von denen nur die erste gespeichert ist: alle neu lesen
        if (needsMaps(match) && this.source.fetchMatchMaps) update = await this.source.fetchMatchMaps(matchId, match.playerId);
        else teams = (await this.source.fetchScoreboard?.(matchId, match.playerId)) ?? null;
      } catch {
        this.backfillPauseUntil = Date.now() + BACKFILL_PAUSE_MS;
      }
      if (update) teams = update.scoreboard ?? null;
      if (!teams?.length) {
        this.boardMisses.set(matchId, { at: Date.now(), count: (miss?.count ?? 0) + 1 });
        return match.scoreboard?.length ? match.scoreboard : null;
      }
      // Frisch lesen: während der Abfrage kann sich das Match geändert haben (z. B. Elo eingetragen)
      const fresh = this.storage.getMatch(matchId) ?? match;
      if (update) Object.assign(fresh, update);
      fresh.scoreboard = teams;
      this.storage.saveMatch(withRating(fresh));
      return teams;
    })();
    this.boardLoads.set(matchId, load);
    try {
      return await load;
    } finally {
      this.boardLoads.delete(matchId);
    }
  }
  private boardMisses = new Map<string, { at: number; count: number }>();
  private boardLoads = new Map<string, Promise<ScoreboardTeam[] | null>>();

  /**
   * Scoreboards (und damit das Rating) älterer Matches im Hintergrund nachladen: ein Match pro Schritt,
   * damit Faceits Abruf-Limit nicht greift. Die Liste der fehlenden wird höchstens alle 10 Minuten neu ermittelt.
   */
  private backfillTimer: NodeJS.Timeout | null = null;
  private backfillQueue: string[] = [];
  private backfillCheckedAt = 0;
  private backfilling = false;
  /** Nach einem Fehler von Faceit (z. B. Abruf-Limit) eine Weile nichts nachladen */
  private backfillPauseUntil = 0;
  private async backfillStep() {
    const playerId = this.state.player?.playerId;
    if (this.backfilling || !playerId || !this.source.fetchScoreboard) return;
    if (this.state.error || Date.now() < this.backfillPauseUntil) return;
    if (!this.backfillQueue.length) {
      if (Date.now() - this.backfillCheckedAt < 10 * 60_000) return;
      this.backfillCheckedAt = Date.now();
      const stored = this.storage.listMatches(playerId, 1000);
      // Scoreboard schon da, nur das Rating fehlt (ältere Version): ohne Faceit direkt eintragen
      for (const m of stored) if (m.scoreboard?.length && m.rating === undefined) this.storage.saveMatch(withRating(m));
      // Matches, für die Faceit dreimal kein Scoreboard hatte, nicht mehr abfragen.
      // Ältere Liga-Matches zuerst: dort fehlen bei Best-of-3 die Maps 2 und 3
      this.backfillQueue = stored
        .filter((m) => (!m.scoreboard?.length || (needsMaps(m) && this.source.fetchMatchMaps)) && (this.boardMisses.get(m.matchId)?.count ?? 0) < BACKFILL_MAX_MISSES)
        .sort((a, b) => Number(needsMaps(b)) - Number(needsMaps(a)))
        .map((m) => m.matchId);
      if (!this.backfillQueue.length) return;
    }
    this.backfilling = true;
    try {
      await this.scoreboard(this.backfillQueue.shift()!);
    } catch {
      // nächster Versuch beim nächsten Durchlauf
    } finally {
      this.backfilling = false;
    }
  }

  /**
   * Hängt Faceits Profil hinterher (es zeigt noch die Elo vor dem neuesten Match, dessen Elo danach aber schon bekannt ist),
   * gilt die bekannte Elo. Sobald das Profil nachzieht, stimmen beide überein.
   */
  private useNewestElo(player: PlayerSnapshot) {
    // Das neueste Match mit Elo; ein Hub-Match danach ändert die Elo nicht
    const newest = this.storage.listMatches(player.playerId, 10).find(isRanked);
    if (!newest || newest.eloBefore == null || newest.eloAfter == null) return;
    if (player.elo !== newest.eloBefore || newest.eloAfter === newest.eloBefore) return;
    // Nur kurz nach dem Match: steht das Profil danach noch auf dem alten Wert, hat Faceit die Elo wohl zurückgenommen
    if (Date.now() - Date.parse(newest.finishedAt) > PROFILE_LAG_MS) return;
    player.elo = newest.eloAfter;
    player.level = levelForElo(newest.eloAfter);
  }

  private eloBefore(playerId: string, finishedAt: string): number | null {
    const before = this.storage.eloHistory(playerId).filter((h) => h.takenAt < finishedAt);
    return before.length ? before[before.length - 1].elo : null;
  }

  /** Für diese Matches wurde die Elo zuletzt bei Faceit nachgeschlagen; ohne Erfolg erst nach ELO_RETRY_MS erneut. */
  private eloLookup = { key: '', at: 0 };
  /** Ob Faceits "Recent Results" mit dem neuesten Match beginnen; wird aus den gespeicherten Matches erkannt. */
  private newestFirst = true;

  /**
   * Die letzten fünf gespeicherten Matches mit Elo-Änderung, neuestes zuerst. Fehlt sie (z. B. Matches vom ersten Start),
   * wird sie aus Faceits Elo-Verlauf nachgeschlagen (Best-Effort) und sonst geschätzt.
   */
  private async recentMatches(player: PlayerSnapshot): Promise<RecentMatch[]> {
    const count = Math.max(player.recentResults.length, 5);
    const stored = this.storage.listMatches(player.playerId, count);
    // Placements ohne Elo bleiben versteckt, bis die Elo nach dem zehnten verteilt wird
    const missing = stored.filter((m) => isRanked(m) && m.eloChange === null && !m.placement && !m.eloHidden);
    const key = missing.map((m) => m.matchId).join();
    const due = key !== this.eloLookup.key || Date.now() - this.eloLookup.at > ELO_RETRY_MS;
    if (missing.length && this.source.fetchEloHistory && due) {
      this.eloLookup = { key, at: Date.now() };
      const history = await this.source.fetchEloHistory(player.playerId, count + 1);
      for (const m of missing) {
        const i = history.findIndex((h) => h.matchId === m.matchId);
        if (i < 0) continue;
        const delta = history[i].delta ?? (i + 1 < history.length ? history[i].elo - history[i + 1].elo : null);
        if (delta === null) continue;
        m.eloAfter = history[i].elo;
        m.eloBefore = history[i].elo - delta;
        m.eloChange = delta;
        // Frisch lesen und nur die Elo ändern, damit ein inzwischen nachgeladenes Scoreboard nicht verloren geht
        const fresh = this.storage.getMatch(m.matchId) ?? m;
        Object.assign(fresh, { eloAfter: m.eloAfter, eloBefore: m.eloBefore, eloChange: delta });
        this.storage.saveMatch(fresh);
      }
    }

    // Ein Best-of-3 bekommt eine Box pro Map (2:0 = zwei, 2:1 = drei), neueste Map zuerst
    const games = stored.flatMap(gamesOf);
    const results = games.map((m) => m.result).join('');
    const faceit = player.recentResults.join('');
    const reversed = [...player.recentResults].reverse().join('');
    // Mit Best-of-3 gibt es mehr Spiele als Ergebnisse bei Faceit: den Anfang vergleichen
    if (results.length >= faceit.length && faceit.length && faceit !== reversed) {
      const head = results.slice(0, faceit.length);
      if (head === faceit) this.newestFirst = true;
      else if (head === reversed) this.newestFirst = false;
    }
    // Matches ohne Elo (z. B. vor dem ersten Start gespielt) bekommen einen Schätzwert
    const typical = this.typicalElo(player.playerId);
    await this.fillMatchMvp(stored);
    const recent: RecentMatch[] = games.slice(0, count).map(({ matchId, result, eloChange, eloEstimated, matchMvp, ranked, map, finishedAt, placement, eloHidden }) => ({
      matchId,
      result,
      // Placement-Match, solange Faceit die Elo versteckt: keine Zahl (–), nicht geschätzt
      eloChange: ranked === false ? 0 : (placement || eloHidden) && eloChange === null ? null : (eloChange ?? (result === 'W' ? typical : -typical)),
      estimated: ranked !== false && !((placement || eloHidden) && eloChange === null) && (eloChange === null || !!eloEstimated),
      mvp: !!matchMvp,
      ranked: ranked !== false,
      map,
      finishedAt,
    }));
    // Noch nicht genug gespeicherte Matches (z. B. Demo-Modus): Rest ohne Elo aus Faceits Ergebnissen auffüllen
    const faceitNewestFirst = this.newestFirst ? player.recentResults : [...player.recentResults].reverse();
    for (const result of faceitNewestFirst.slice(recent.length)) recent.push({ matchId: '', result, eloChange: result === 'W' ? typical : -typical, estimated: true, mvp: false, ranked: true, map: '', finishedAt: '' });
    // Im Overlay immer neuestes Match links, dann nach rechts immer älter
    return recent;
  }

  private publish(match: MatchResult, announce: boolean) {
    this.storage.saveMatch(match);
    if (announce) this.emit('match', match);
  }

  /** Die Match-Historie wird nur neu geladen, wenn seit der letzten Berechnung ein Match dazukam (auch eins ohne Elo). */
  private seasonMatchesAt = '';

  /**
   * Neue Season = Faceit setzt die Elo zurück (bzw. versteckt sie zur Kalibrierung). Erkannt, wenn sich die Elo um mindestens 50
   * ändert, ohne dass ein Matchmaking-Match dazukam; kleinere Änderungen sind z. B. Elo-Rückgaben nach einem Cheater-Bann.
   * Dann beginnt die Season jetzt; sonst bleibt das Datum, auch ein eigenes aus dem Editor.
   */
  private detectSeasonReset(previous: PlayerSnapshot | null, player: PlayerSnapshot, newRanked: number) {
    if (!previous || previous.playerId !== player.playerId || !previous.elo || newRanked !== 0) return;
    if (player.matches !== previous.matches || Math.abs(player.elo - previous.elo) < 50) return;
    const now = new Date().toISOString();
    this.state.seasonStart = now.slice(0, 10);
    this.storage.setSetting('seasonStart', this.state.seasonStart);
    this.storage.setSetting('seasonResetAt', now);
    // Bezug für die Verteilung nach den Placements: die Elo nach dem Reset
    this.storage.setSetting('placementEloBefore', String(player.elo));
  }

  /** Ist ein bekannter Season-Start vorbei und noch nicht übernommen: Season beginnt dort, mit Kalibrierung ab dann. */
  private applyKnownSeason(playerId: string) {
    // Demo-Daten haben keine echte Season
    if (this.source.demo) return;
    const start = SEASON_STARTS.filter((s) => Date.parse(s) <= Date.now()).at(-1);
    if (!start) return;
    const resetAt = this.storage.getSetting('seasonResetAt');
    // Schon übernommen. Ein Reset bis 14 Tage danach ist dieselbe Season (z. B. ältere Version erkannte erst die Elo-Freigabe)
    if (resetAt === start || (resetAt && resetAt > start && Date.parse(resetAt) - Date.parse(start) > SAME_SEASON_MS)) return;
    // Ein eigenes, späteres Datum aus dem Editor bleibt
    if (!resetAt && this.state.seasonStart > start.slice(0, 10)) return;
    this.state.seasonStart = start.slice(0, 10);
    this.storage.setSetting('seasonStart', this.state.seasonStart);
    this.storage.setSetting('seasonResetAt', start);
    this.state.season = this.seasonLive = null;
    // Placements dieser Season schon verteilt: nur das Datum zurücksetzen, die Matches bleiben
    if (this.storage.getSetting('placementsSettled') === start) return;
    // Die Elo vor den Placements: der letzte Stand vor dem Season-Start (Faceit zeigt sie bis nach dem zehnten weiter an).
    // Ohne Stand davor (z. B. erst danach eingerichtet) lässt sich nichts verteilen: Placements dann nicht nachbilden
    const before = this.storage.eloHistory(playerId).filter((p) => p.takenAt < start).at(-1);
    if (!before) {
      this.storage.setSetting('placementsSettled', start);
      return;
    }
    this.storage.setSetting('placementEloBefore', String(before.elo));
    // Schon gespeicherte Placement-Matches (vor dieser Erkennung) haben geschätzte Elo: zurück auf „noch versteckt“
    const placed = this.sessionMatches(playerId, start, 5000).filter(isRanked).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).slice(0, PLACEMENTS);
    for (const m of placed) {
      if (m.eloChange !== null && !m.eloEstimated && m.eloBefore !== before.elo) continue;
      Object.assign(m, { placement: true, eloChange: null, eloEstimated: false, eloBefore: null, eloAfter: null });
      this.storage.saveMatch(m);
    }
  }

  /** Placements der aktuellen Season noch nicht aufgelöst (Elo versteckt) */
  private placementsOpen(): boolean {
    const resetAt = this.storage.getSetting('seasonResetAt');
    const before = Number(this.storage.getSetting('placementEloBefore'));
    return !!resetAt && this.storage.getSetting('placementsSettled') !== resetAt && Number.isFinite(before) && before > 0;
  }

  /** Ob ein Matchmaking-Match zu Ende `finishedAt` eines der Placement-Matches ist: Elo noch versteckt und noch keine 10 seit dem Reset. */
  private isPlacement(playerId: string, finishedAt: string, elo: number): boolean {
    const resetAt = this.storage.getSetting('seasonResetAt');
    if (!resetAt || finishedAt < resetAt || !this.placementsOpen()) return false;
    // Zeigt Faceit schon eine andere Elo als vor dem Reset, sind die Placements vorbei
    if (elo !== Number(this.storage.getSetting('placementEloBefore'))) return false;
    const before = this.sessionMatches(playerId, resetAt, 5000).filter((m) => isRanked(m) && m.finishedAt < finishedAt);
    return before.length < PLACEMENTS;
  }

  /**
   * Nach den 10 Placement-Matches zeigt Faceit die neue Elo. Die Änderung gegenüber der Elo vor dem Reset wird auf die
   * 10 Matches verteilt (Siege bringen gleich viel, wie Niederlagen kosten; geschätzt). Einmal pro Season.
   */
  private settlePlacements(player: PlayerSnapshot): boolean {
    const resetAt = this.storage.getSetting('seasonResetAt');
    if (!resetAt || this.storage.getSetting('placementsSettled') === resetAt) return false;
    const ranked = this.sessionMatches(player.playerId, resetAt, 5000)
      .filter(isRanked)
      .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
      .slice(0, PLACEMENTS);
    const placements = ranked;
    if (placements.length < PLACEMENTS) return false;
    // Ist unter den ersten 10 schon ein Match mit gemessener Elo, fehlen Placements (z. B. offline gespielt):
    // keine echten Matches als Placements umschreiben, nur abschließen
    if (ranked.some((m) => !m.placement && m.eloChange !== null && !m.eloEstimated)) {
      this.storage.setSetting('placementsSettled', resetAt);
      return false;
    }
    const before = Number(this.storage.getSetting('placementEloBefore'));
    // Elo noch versteckt (Faceit zeigt weiter die alte): weiter warten
    if (!Number.isFinite(before) || before <= 0 || player.elo === before) return false;
    // Matches nach dem zehnten: ihre Elo gehört nicht zu den Placements. Enthält eins die Freigabe (Elo davor = alte Elo),
    // ist seine Änderung der ganze Sprung: auf einen üblichen Wert schätzen
    const later = this.sessionMatches(player.playerId, placements[placements.length - 1].finishedAt, 5000)
      .filter((m) => isRanked(m) && !placements.some((p) => p.matchId === m.matchId));
    // Noch wartende Matches danach (Freigabe kam zusammen mit ihnen): geschätzt, und nicht mehr auf die Elo warten
    for (const p of this.pending) {
      if (placements.some((x) => x.matchId === p.match.matchId)) continue;
      p.match.eloBefore = player.elo;
      later.push(p.match);
    }
    const typical = this.typicalElo(player.playerId);
    for (const m of later) {
      if ((m.eloBefore !== before && m.eloChange !== null) || m.eloHidden || m.eloManual) continue;
      m.eloChange = m.result === 'W' ? typical : -typical;
      m.eloEstimated = true;
      if (this.storage.hasMatch(m.matchId)) this.storage.saveMatch(m);
    }
    const total = player.elo - later.reduce((sum, m) => sum + (m.eloChange ?? 0), 0) - before;
    const wins = placements.filter((m) => m.result === 'W').length;
    const losses = placements.length - wins;
    const per = wins !== losses ? total / (wins - losses) : Number.NaN;
    let elo = before;
    for (const m of placements) {
      // Passt die Richtung (mehr Siege und Gewinn, mehr Niederlagen und Verlust): Siege +, Niederlagen −; sonst gleich verteilt
      m.eloChange = Math.round(per > 0 ? (m.result === 'W' ? per : -per) : total / placements.length);
      m.eloEstimated = true;
      m.placement = true;
    }
    // Rundungsrest beim letzten, damit die Summe genau stimmt
    const last = placements[placements.length - 1];
    last.eloChange! += total - placements.reduce((sum, m) => sum + m.eloChange!, 0);
    for (const m of placements) {
      m.eloBefore = elo;
      elo += m.eloChange!;
      m.eloAfter = elo;
      // Frisch lesen und nur die Elo ändern
      const fresh = this.storage.getMatch(m.matchId) ?? m;
      Object.assign(fresh, { eloChange: m.eloChange, eloEstimated: true, placement: true, eloBefore: m.eloBefore, eloAfter: m.eloAfter });
      this.storage.saveMatch(fresh);
    }
    this.storage.setSetting('placementsSettled', resetAt);
    // „Elo heute“: die Session begann mit der alten Elo. Placements der Session zählen mit ihrer verteilten Elo,
    // die davor nicht: Start-Elo = Elo vor dem ersten Placement der Session
    // Nur wenn die Session mit der versteckten (alten) Elo begann; sonst stimmt ihr Start schon
    const session = this.loadSession();
    if (session && session.startElo === before) {
      const first = placements.find((m) => m.finishedAt >= session.startedAt);
      if (first?.eloBefore != null) session.startElo = first.eloBefore;
      else session.startElo += total; // alle Placements vor der Session: die Freigabe ist kein heutiger Gewinn
      this.saveSession(session);
    }
    return true;
  }

  /** Nach einem erkannten Elo-Reset zählen die ersten 10 Matchmaking-Matches ab dem Reset (ohne Spiele ohne Elo) zur Kalibrierung. */
  private calibration(playerId: string): LiveState['calibration'] {
    const resetAt = this.storage.getSetting('seasonResetAt');
    if (!resetAt || this.state.seasonStart !== resetAt.slice(0, 10) || !this.placementsOpen()) return null;
    // Nur solange Faceit die Elo versteckt (weiter die Elo von vor dem Reset zeigt), auch nach dem zehnten bis zur Freigabe
    if (this.storage.latestSnapshot(playerId)?.elo !== Number(this.storage.getSetting('placementEloBefore'))) return null;
    const ranked = this.sessionMatches(playerId, resetAt, 5000)
      .filter(isRanked)
      .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
      .slice(0, PLACEMENTS);
    // Solange Faceit die Elo versteckt, hat kein Placement eine Elo (z. B. vorher aus Faceits Elo-Verlauf übernommen)
    for (const m of ranked) {
      // Von Hand eingetragene Werte bleiben
      if ((m.placement && m.eloChange === null) || m.eloManual) continue;
      Object.assign(m, { placement: true, eloChange: null, eloEstimated: false, eloBefore: null, eloAfter: null });
      this.storage.saveMatch(m);
    }
    const wins = ranked.filter((m) => m.result === 'W').length;
    return { wins, losses: ranked.length - wins };
  }

  private async updateSeason(player: PlayerSnapshot) {
    const start = this.state.seasonStart;
    if (!start) {
      this.state.season = this.seasonLive = null;
      return;
    }
    const at = `${player.matches}:${this.storage.listMatches(player.playerId, 1)[0]?.matchId ?? ''}`;
    // Wartet ein neues Match noch auf Faceits Season-Stats: bei jedem Abruf nachsehen
    const waiting = this.missingSeasonStats().length > 0;
    if (this.seasonLive?.start === start && this.seasonMatchesAt === at && !waiting) {
      this.state.season = this.seasonLive;
      return;
    }
    const record = await this.source.fetchRecordSince(player.playerId, new Date(start));
    const { matches, wins } = record;
    this.seasonMatchesAt = at;
    this.seasonStatIds = record.statIds;
    // Liefert Faceit keine Match-Stats, zählen die gespeicherten Matches seit Season-Start
    const saved = record.kd === null ? this.savedAverages(player.playerId, new Date(start).toISOString()) : null;
    this.state.season = {
      start,
      matches,
      wins,
      losses: matches - wins,
      winRate: matches ? Math.round((wins / matches) * 100) : 0,
      kd: saved ? saved.kd : record.kd,
      hsPercent: saved ? saved.hsPercent : record.hsPercent,
      adr: saved ? saved.adr : record.adr,
      statsFromFaceit: !saved,
    };
    this.seasonLive = this.state.season;
  }

  private savedAverages(playerId: string, since: string): Pick<SeasonStats, 'kd' | 'hsPercent' | 'adr'> {
    // Über die Matches selbst (ein Best-of-3 mit seinen Summen über alle Maps): K/D = Kills durch Tode,
    // HS % = Kopfschüsse durch Kills, echte ADR = Schaden durch Runden. So zeigt eine Session mit nur einem Match
    // genau dessen Werte
    const played = this.sessionMatches(playerId, since, 5000);
    if (!played.length) return { kd: null, hsPercent: null, adr: null };
    const kills = played.reduce((sum, m) => sum + m.kills, 0);
    const deaths = played.reduce((sum, m) => sum + m.deaths, 0);
    const headshots = played.reduce((sum, m) => sum + (m.headshots ?? (m.hsPercent * m.kills) / 100), 0);
    const withAdr = played.filter((m) => m.adr !== null);
    // Runden: gespeichert, sonst aus dem Endstand. Ein Endstand wie "2 / 1" ist der einer Serie (ältere Matches):
    // dann so viele Runden pro Map wie im Schnitt der übrigen; ganz ohne Angaben 24 pro Map
    // Ein Best-of-3 ohne gespeicherte Runden: aus den Endständen seiner Maps ("2 / 13" + "10 / 13")
    const fromMaps = (m: MatchResult) => {
      if (!m.maps || m.maps.length < 2) return null;
      const each = m.maps.map((x) => x.rounds ?? roundsOfScore(x.score));
      return each.every((r) => r != null) ? each.reduce((a, b) => a! + b!, 0)! : null;
    };
    const exact = (m: MatchResult) => m.rounds ?? fromMaps(m) ?? (isSeriesScore(m.score) ? null : roundsOfScore(m.score));
    // Übliche Runden pro Map (ein Best-of-3 zählt mit seinen Maps)
    const mapsOf = (m: MatchResult) => (m.maps && m.maps.length > 1 ? m.maps.length : 1);
    const knownMatches = withAdr.filter((m) => exact(m) != null);
    const knownMaps = knownMatches.reduce((sum, m) => sum + mapsOf(m), 0);
    const usual = knownMaps ? knownMatches.reduce((sum, m) => sum + exact(m)!, 0) / knownMaps : 24;
    const rounds = (m: MatchResult) => exact(m) ?? usual * (isSeriesScore(m.score) ? (roundsOfScore(m.score) ?? 1) : 1);
    const adrRounds = withAdr.reduce((sum, m) => sum + rounds(m), 0);
    // Schaden: bei einem Best-of-3 mit ADR und Runden jeder Map deren Summe (ungerundet, wie Faceits Zeilen), sonst ADR × Runden
    const damage = (m: MatchResult) => {
      const maps = m.maps && m.maps.length > 1 ? m.maps : null;
      if (maps && maps.every((x) => x.adr != null && (x.rounds ?? roundsOfScore(x.score)) != null)) {
        return maps.reduce((sum, x) => sum + x.adr! * (x.rounds ?? roundsOfScore(x.score))!, 0);
      }
      return m.adr! * rounds(m);
    };
    return {
      kd: Math.round((kills / Math.max(1, deaths)) * 100) / 100,
      hsPercent: kills ? Math.round((headshots / kills) * 100) : Math.round(played.reduce((sum, m) => sum + m.hsPercent, 0) / played.length),
      adr: withAdr.length ? Math.round((withAdr.reduce((sum, m) => sum + damage(m), 0) / adrRounds) * 10) / 10 : null,
    };
  }

  private newSession(player: PlayerSnapshot): Session {
    return {
      playerId: player.playerId,
      startedAt: new Date().toISOString(),
      startElo: player.elo,
      startMatches: player.matches,
      startWins: player.wins,
    };
  }

  private loadSession(): Session | null {
    const raw = this.storage.getSetting('session');
    return raw ? (JSON.parse(raw) as Session) : null;
  }

  private saveSession(session: Session) {
    this.storage.setSetting('session', JSON.stringify(session));
  }
}
