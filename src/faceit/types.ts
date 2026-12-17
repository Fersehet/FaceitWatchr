/** Normalisierter Stand eines Spielers, unabhängig davon, ob er von Faceit oder aus dem Demo-Modus kommt. */
export interface PlayerSnapshot {
  playerId: string;
  nickname: string;
  avatar: string;
  /** Bild-URL des ausgerüsteten Faceit-Avatar-Rahmens, leer = keiner gefunden */
  avatarFrame: string;
  country: string;
  elo: number;
  level: number;
  matches: number;
  wins: number;
  winRate: number;
  kd: number;
  hsPercent: number;
  adr: number | null;
  currentStreak: number;
  longestStreak: number;
  recentResults: ('W' | 'L')[];
  fetchedAt: string;
}

export interface MatchRecord {
  matches: number;
  wins: number;
  /** Durchschnittswerte über diese Matches, null = Faceit hat keine Match-Stats geliefert */
  kd: number | null;
  hsPercent: number | null;
  adr: number | null;
  /** IDs der Matches, zu denen Faceit schon Stats geliefert hat (fehlt = unbekannt) */
  statIds?: string[];
}

/** Ein abgeschlossenes Match aus Sicht des getrackten Spielers. Wird gespeichert und an Editor und Overlay verteilt. */
export interface MatchResult {
  matchId: string;
  playerId: string;
  nickname: string;
  avatar: string;
  avatarFrame: string;
  finishedAt: string;
  result: 'W' | 'L';
  map: string;
  score: string;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  adr: number | null;
  hsPercent: number;
  mvps: number | null;
  /** false = Match ohne Elo (z. B. Hub, Turnier, Liga oder Custom), zählt in allen Stats, aber nicht im Ø Elo pro Match. Fehlt bei alten Matches = mit Elo */
  ranked?: boolean;
  /** Match-MVP = meiste Kills aller Spieler im Match (Gleichstand zählt). undefined = noch nicht ermittelt */
  matchMvp?: boolean;
  /** Eines der 10 Placement-Matches zu Season-Beginn: Faceit versteckt die Elo, ihre Änderung wird erst danach verteilt */
  placement?: boolean;
  /** Elo-Änderung im Editor auf „–“ gesetzt: keine Zahl zeigen und nicht schätzen */
  eloHidden?: boolean;
  /** Elo-Änderung im Editor von Hand eingetragen */
  eloManual?: boolean;
  /** Elo-Werte sind nur beim neuesten Match eines Abrufs bekannt, sonst null. */
  eloBefore: number | null;
  eloAfter: number | null;
  eloChange: number | null;
  /** true = eloChange ist geschätzt (z. B. mehrere Matches zwischen zwei Abrufen), nicht gemessen oder eingetragen */
  eloEstimated?: boolean;
  level: number;
  url: string;
  /** HLTV-Rating 1.0 des Spielers in diesem Match (siehe rating1). Fehlt bei älteren Matches */
  rating?: number | null;
  /** Beide Teams mit allen Spielern, eigenes Team zuerst. Fehlt bei älteren Matches, wird beim ersten Aufklappen nachgeladen.
   *  Bei mehreren Maps (z. B. Best-of-3 in Ligen) die Summe über alle Maps, Teampunkte = gewonnene Maps */
  scoreboard?: ScoreboardTeam[];
  /** Kopfschüsse und gespielte Runden (bei mehreren Maps alle zusammen), für HS % und echte ADR über mehrere Matches. Fehlen bei älteren Matches */
  headshots?: number;
  rounds?: number | null;
  /** Anzahl gespielter Maps. Fehlt bei älteren Matches (dort wurde nur die erste Map gelesen) */
  mapCount?: number;
  /** Jede Map einzeln, nur bei mehr als einer Map. Match-Werte oben (Ergebnis, Kills, ADR, Rating …) gelten dann für alle Maps zusammen */
  maps?: MatchMap[];
}

/** Eine Map eines Matches mit mehreren Maps (Best-of-2/3/5). */
export interface MatchMap {
  map: string;
  /** Runden, eigene zuerst, z. B. "13 / 9" */
  score: string;
  result: 'W' | 'L';
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  adr: number | null;
  hsPercent: number;
  mvps: number | null;
  rating: number | null;
  scoreboard?: ScoreboardTeam[];
  headshots?: number;
  rounds?: number | null;
}

/** Ein Spieler im Scoreboard eines Matches. */
export interface ScoreboardPlayer {
  playerId: string;
  nickname: string;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  adr: number | null;
  hsPercent: number;
  mvps: number | null;
  /** HLTV-Rating 1.0, aus Kills, Toden, Runden und Multikills berechnet; null = Runden unbekannt */
  rating: number | null;
}

/** Ein Team im Scoreboard, Spieler nach Kills sortiert. */
export interface ScoreboardTeam {
  name: string;
  /** Gewonnene Runden, null = unbekannt */
  score: number | null;
  won: boolean;
  players: ScoreboardPlayer[];
}

/** Eintrag im Widget "Letzte Matches": Ergebnis und Elo-Änderung (null = unbekannt). */
export interface RecentMatch {
  matchId: string;
  result: 'W' | 'L';
  eloChange: number | null;
  /** Geschätzt statt gemessen; im Editor lässt sich der echte Wert nachtragen */
  estimated: boolean;
  /** Im Overlay mit Krone markiert */
  mvp: boolean;
  /** false = Match ohne Elo (Hub, Turnier, …), eloChange ist dann 0 */
  ranked: boolean;
  map: string;
  finishedAt: string;
}

/** Elo-Stand direkt nach einem Match. */
export interface EloAfterMatch {
  matchId: string;
  elo: number;
  /** Elo-Änderung durch das Match, falls Faceit sie direkt mitliefert */
  delta: number | null;
}

/** Was sich an einem gespeicherten Match ändert, wenn alle Maps neu gelesen werden. */
export type MatchMapsUpdate = Pick<MatchResult, 'result' | 'map' | 'score' | 'kills' | 'deaths' | 'assists' | 'kd' | 'adr' | 'hsPercent' | 'mvps' | 'matchMvp' | 'scoreboard' | 'rating' | 'mapCount' | 'maps' | 'headshots' | 'rounds'>;

export type MatchDetails = Omit<MatchResult, 'avatar' | 'avatarFrame' | 'eloBefore' | 'eloAfter' | 'eloChange' | 'eloEstimated' | 'level'>;

export interface StatsSource {
  readonly demo: boolean;
  fetchPlayer(nickname: string): Promise<PlayerSnapshot>;
  /** Siege, Matches, K/D, HS % und ADR aller Faceit-Matches (auch Hubs, Turniere, Ligen) seit einem Zeitpunkt (z. B. Season-Start). */
  fetchRecordSince(playerId: string, since: Date): Promise<MatchRecord>;
  /** Die letzten `count` Matches, neueste zuerst. Details werden nur für Matches geladen, die `isKnown` nicht kennt. */
  fetchRecentMatches(playerId: string, count: number, isKnown: (matchId: string) => boolean): Promise<MatchDetails[]>;
  /** Bild-URL des Avatar-Rahmens oder '' (nicht Teil der offiziellen Data API, daher Best-Effort). */
  fetchAvatarFrame(playerId: string): Promise<string>;
  /** Elo nach den letzten `count` Matches, neueste zuerst (Best-Effort, [] wenn nicht verfügbar). */
  fetchEloHistory?(playerId: string, count: number): Promise<EloAfterMatch[]>;
  /** Ob der Spieler im Match die meisten Kills hatte; null = nicht ermittelbar. Für ältere gespeicherte Matches. */
  fetchMatchMvp?(matchId: string, playerId: string): Promise<boolean | null>;
  /** Scoreboard eines Matches (eigenes Team zuerst); null = nicht ermittelbar. Für ältere gespeicherte Matches. */
  fetchScoreboard?(matchId: string, playerId: string): Promise<ScoreboardTeam[] | null>;
  /** Alle Maps eines Matches neu gelesen (Ergebnis, Stats, Scoreboards); null = nicht ermittelbar. Für ältere Matches, von denen nur die erste Map gespeichert ist. */
  fetchMatchMaps?(matchId: string, playerId: string): Promise<MatchMapsUpdate | null>;
}

/**
 * HLTV-Rating 1.0 (offene Formel von HLTV): Kills pro Runde, Überleben und Runden mit mehreren Kills,
 * jeweils am Durchschnitt gemessen; 1,00 = Durchschnitt. Faceit zeigt kein Rating, die Zutaten stecken
 * aber in den Match-Stats. multi = Runden mit 2, 3, 4 und 5 Kills.
 */
export function rating1(kills: number, deaths: number, rounds: number | null, multi: [number, number, number, number]): number | null {
  if (!rounds || rounds <= 0) return null;
  const [k2, k3, k4, k5] = multi;
  const k1 = Math.max(0, kills - 2 * k2 - 3 * k3 - 4 * k4 - 5 * k5);
  const killRating = kills / rounds / 0.679;
  const survivalRating = (rounds - deaths) / rounds / 0.317;
  const multiRating = (k1 + 4 * k2 + 9 * k3 + 16 * k4 + 25 * k5) / rounds / 1.277;
  return Math.round(((killRating + 0.7 * survivalRating + multiRating) / 2.7) * 100) / 100;
}

/** Faceit CS2 Level-Grenzen (Mindest-Elo pro Level). */
export const LEVEL_THRESHOLDS = [0, 501, 751, 901, 1051, 1201, 1351, 1531, 1751, 2001];

export function levelForElo(elo: number): number {
  let level = 1;
  LEVEL_THRESHOLDS.forEach((min, i) => {
    if (elo >= min) level = i + 1;
  });
  return level;
}

/** Gespielte Runden aus einem Endstand wie "13 / 9" (Reihenfolge egal); null, wenn nicht lesbar. */
export function roundsOfScore(score: unknown): number | null {
  const parts = String(score ?? '').split('/').map((x) => Number.parseInt(x.trim(), 10));
  return parts.length === 2 && parts.every((x) => x >= 0) && parts[0] + parts[1] > 0 ? parts[0] + parts[1] : null;
}
