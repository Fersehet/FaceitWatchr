import { rating1, roundsOfScore, type EloAfterMatch, type MatchDetails, type MatchMap, type MatchMapsUpdate, type MatchRecord, type PlayerSnapshot, type ScoreboardPlayer, type ScoreboardTeam, type StatsSource } from './types.ts';

const BASE_URL = 'https://open.faceit.com/data/v4';
const GAME = 'cs2';

type Lifetime = Record<string, unknown>;

function num(...values: unknown[]): number | null {
  for (const v of values) {
    const n = typeof v === 'number' ? v : Number(v);
    if (v !== undefined && v !== null && v !== '' && Number.isFinite(n)) return n;
  }
  return null;
}

/** Zugriff auf die offizielle Faceit Data API v4. */
export class FaceitClient implements StatsSource {
  readonly demo = false;

  constructor(private readonly apiKey: string) {}

  /** Matches, deren Stats Faceit nicht lieferte (nur damit der Fehler nicht bei jedem Abruf neu im Log steht) */
  private readonly statsFailed = new Set<string>();

  private async get<T>(path: string): Promise<T> {
    const res = await fetch(BASE_URL + path, {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) throw new Error('errApiKey');
    if (res.status === 404) throw new Error('errPlayerNotFound');
    if (res.status === 429) throw new Error('errRateLimit');
    if (!res.ok) throw new Error(`errFaceitApi|${res.status}`);
    return (await res.json()) as T;
  }

  async fetchPlayer(nickname: string): Promise<PlayerSnapshot> {
    const player = await this.get<any>(`/players?nickname=${encodeURIComponent(nickname)}&game=${GAME}`);
    const game = player.games?.[GAME];
    if (!game) throw new Error(`errNoCs2|${player.nickname}`);

    const stats = await this.get<any>(`/players/${player.player_id}/stats/${GAME}`);
    const l: Lifetime = stats.lifetime ?? {};

    const matches = num(l['Matches'], l['Total Matches']) ?? 0;
    const winRate = num(l['Win Rate %']) ?? 0;
    const recent = Array.isArray(l['Recent Results']) ? (l['Recent Results'] as unknown[]) : [];

    return {
      playerId: player.player_id,
      nickname: player.nickname,
      avatar: player.avatar ?? '',
      avatarFrame: '',
      country: player.country ?? '',
      elo: num(game.faceit_elo) ?? 0,
      level: num(game.skill_level) ?? 1,
      matches,
      wins: num(l['Wins']) ?? Math.round((matches * winRate) / 100),
      winRate,
      kd: num(l['Average K/D Ratio'], l['K/D Ratio']) ?? 0,
      hsPercent: num(l['Average Headshots %'], l['Total Headshots %']) ?? 0,
      adr: num(l['ADR'], l['Average ADR']),
      currentStreak: num(l['Current Win Streak']) ?? 0,
      longestStreak: num(l['Longest Win Streak']) ?? 0,
      recentResults: recent.map((r) => (String(r) === '1' ? 'W' : 'L')),
      fetchedAt: new Date().toISOString(),
    };
  }

  async fetchRecordSince(playerId: string, since: Date): Promise<MatchRecord> {
    const from = Math.floor(since.getTime() / 1000);
    const pageSize = 100;
    let matches = 0;
    let wins = 0;
    const ids = new Set<string>();
    const wonSeries = new Map<string, boolean>();
    // Höchstens 20 Seiten (2000 Matches), damit das Rate-Limit nicht gesprengt wird
    for (let offset = 0; offset < 2000; offset += pageSize) {
      const page = await this.get<any>(
        `/players/${playerId}/history?game=${GAME}&from=${from}&offset=${offset}&limit=${pageSize}`,
      );
      const items: any[] = page.items ?? [];
      for (const m of items) {
        if (!isFinished(m)) continue;
        const winner = m.results?.winner;
        const team = Object.entries(m.teams ?? {}).find(([, t]: [string, any]) =>
          (t.players ?? []).some((p: any) => p.player_id === playerId),
        )?.[0];
        if (!winner || !team) continue;
        matches += 1;
        if (team === winner) wins += 1;
        ids.add(m.match_id);
        wonSeries.set(m.match_id, team === winner);
      }
      if (items.length < pageSize) break;
    }
    const { perMatch, ...stats } = await this.statsOf(playerId, ids);
    // Wie in der Session zählt jede Map eines Best-of-3 als eigenes Spiel: statt der Serie ihre Maps und deren Siege.
    // Matches ohne Stats bei Faceit bleiben mit dem Ergebnis der Serie gezählt
    for (const [id, games] of perMatch) {
      matches += games.maps - 1;
      wins += games.wins - (wonSeries.get(id) ? 1 : 0);
    }
    return { matches, wins, ...stats, statIds: [...perMatch.keys()] };
  }

  /**
   * K/D, HS % und ADR über genau diese Matches. Die Stats pro Match kommen seitenweise (neueste zuerst)
   * von /players/{id}/games/cs2/stats; gezählt werden nur die übergebenen Matches.
   */
  private async statsOf(playerId: string, ids: Set<string>): Promise<Pick<MatchRecord, 'kd' | 'hsPercent' | 'adr'> & { perMatch: Map<string, { maps: number; wins: number }> }> {
    // Faceit liefert hier eine Zeile pro Map (ein Best-of-3 = bis zu 3 Zeilen mit derselben Match-ID)
    const perMatch = new Map<string, { maps: number; wins: number }>();
    const none = { kd: null, hsPercent: null, adr: null, perMatch };
    if (!ids.size) return none;
    const pageSize = 100;
    let kills = 0, deaths = 0, headshots = 0, hsSum = 0, adrSum = 0, adrWeight = 0, found = 0;
    try {
      // Neueste Zeilen zuerst. Weiterblättern, solange die Seite noch Zeilen dieser Matches hatte: so kommen auch die
      // restlichen Maps eines Best-of-3, das über eine Seitengrenze geht. Hatte eine Seite keine mehr und wurde schon
      // etwas gefunden, liegt der Rest vor dem Zeitraum (z. B. ein Match ohne Stats bei Faceit): aufhören
      for (let offset = 0; offset < 2000; offset += pageSize) {
        const page = await this.get<any>(`/players/${playerId}/games/${GAME}/stats?offset=${offset}&limit=${pageSize}`);
        const items: any[] = page.items ?? [];
        let hits = 0;
        for (const item of items) {
          const s = item.stats ?? item;
          const id = String(s['Match Id'] ?? '');
          if (!ids.has(id)) continue;
          hits += 1;
          found += 1;
          const games = perMatch.get(id) ?? { maps: 0, wins: 0 };
          games.maps += 1;
          if (String(s['Result']) === '1') games.wins += 1;
          perMatch.set(id, games);
          const k = num(s['Kills']) ?? 0;
          kills += k;
          deaths += num(s['Deaths']) ?? 0;
          // HS % nach Kills gewichtet (Kopfschüsse durch Kills), wie im Match und in der Session
          headshots += num(s['Headshots']) ?? ((num(s['Headshots %']) ?? 0) * k) / 100;
          hsSum += num(s['Headshots %']) ?? 0;
          const adr = num(s['ADR']);
          if (adr !== null) {
            // ADR nach Runden gewichtet, damit kurze Matches nicht genauso zählen wie lange
            const rounds = num(s['Rounds']) ?? roundsOfScore(s['Score']) ?? 24;
            adrSum += adr * rounds;
            adrWeight += rounds;
          }
        }
        if (items.length < pageSize) break;
        if (!hits && found) break;
      }
    } catch {
      // Abbruch mittendrin: lieber gar keine Maps zählen als nur einen Teil
      return { ...none, perMatch: new Map() };
    }
    if (!found) return none;
    return {
      kd: Math.round((kills / Math.max(1, deaths)) * 100) / 100,
      hsPercent: kills ? Math.round((headshots / kills) * 100) : Math.round(hsSum / found),
      adr: adrWeight ? Math.round((adrSum / adrWeight) * 10) / 10 : null,
      perMatch,
    };
  }

  async fetchRecentMatches(playerId: string, count: number, isKnown: (matchId: string) => boolean): Promise<MatchDetails[]> {
    // Alle Faceit-Matches zählen (Matchmaking, Hubs, Turniere, Ligen); etwas mehr laden, falls noch laufende dabei sind
    const history = await this.get<any>(`/players/${playerId}/history?game=${GAME}&offset=0&limit=${count + 5}`);
    const results: MatchDetails[] = [];
    const items = (history.items ?? []).filter((m: any) => isFinished(m)).slice(0, count);
    for (const m of items) {
      if (isKnown(m.match_id)) continue;
      let stats: any;
      try {
        stats = await this.get<any>(`/matches/${m.match_id}/stats`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // Falscher Schlüssel oder Abruf-Limit betreffen alle Matches: abbrechen. Alles andere (z. B. 404, weil Faceit für dieses
        // Match keine Stats hat oder noch nicht hat) betrifft nur dieses eine Match und darf die übrigen nicht blockieren.
        if (message === 'errApiKey' || message === 'errRateLimit') throw err;
        if (!this.statsFailed.has(m.match_id)) {
          this.statsFailed.add(m.match_id);
          console.error(`Stats von Match ${m.match_id} nicht verfügbar (${message}), wird übersprungen und später erneut versucht`);
        }
        continue;
      }
      this.statsFailed.delete(m.match_id);
      const details = matchFromStats(stats, playerId, ownWonSeries(m, playerId));
      if (!details) continue;
      results.push({
        matchId: m.match_id,
        playerId,
        finishedAt: new Date((num(m.finished_at) ?? Date.now() / 1000) * 1000).toISOString(),
        ranked: isRanked(m),
        url: String(m.faceit_url ?? '').replace('{lang}', 'de'),
        ...details,
      });
    }
    return results;
  }

  async fetchMatchMvp(matchId: string, playerId: string): Promise<boolean | null> {
    const stats = await this.get<any>(`/matches/${matchId}/stats`);
    return matchFromStats(stats, playerId, null)?.matchMvp ?? null;
  }

  async fetchScoreboard(matchId: string, playerId: string): Promise<ScoreboardTeam[] | null> {
    const stats = await this.get<any>(`/matches/${matchId}/stats`);
    return matchFromStats(stats, playerId, null)?.scoreboard ?? null;
  }

  async fetchMatchMaps(matchId: string, playerId: string): Promise<MatchMapsUpdate | null> {
    const stats = await this.get<any>(`/matches/${matchId}/stats`);
    // Gewinner der Serie aus den Match-Details (entscheidet z. B. ein 1:1 im Best-of-2); ohne sie zählen die gewonnenen Maps
    const match = await this.get<any>(`/matches/${matchId}`).catch(() => null);
    const details = matchFromStats(stats, playerId, ownWonSeries(match, playerId));
    if (!details) return null;
    const { nickname: _, ...update } = details;
    return update;
  }

  /**
   * Die offizielle Data API liefert keine Kosmetik. Die Faceit-Webseite lädt den ausgerüsteten
   * Avatar-Rahmen über die interne Schnittstelle /api/user-summary/v2/list (POST {"ids": [...]}).
   * Ändert Faceit diese Schnittstelle, gibt es einfach keinen Rahmen.
   */
  async fetchAvatarFrame(playerId: string): Promise<string> {
    try {
      const res = await fetch('https://www.faceit.com/api/user-summary/v2/list', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 FaceitWatchr' },
        body: JSON.stringify({ ids: [playerId] }),
      });
      if (!res.ok) return '';
      return pickFrameUrl(await res.json());
    } catch {
      return '';
    }
  }

  /**
   * Die Data API liefert keine Elo pro Match. Die Faceit-Webseite zeigt sie im Elo-Verlauf über die interne
   * Schnittstelle /api/stats/v1/stats/time/users/{id}/games/cs2 ("elo" = Stand nach dem Match, "elo_delta" = Änderung).
   * Ändert Faceit diese Schnittstelle, bleibt die Elo-Änderung älterer Matches einfach unbekannt.
   */
  async fetchEloHistory(playerId: string, count: number): Promise<EloAfterMatch[]> {
    try {
      const res = await fetch(`https://www.faceit.com/api/stats/v1/stats/time/users/${playerId}/games/${GAME}?page=0&size=${count}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 FaceitWatchr' },
      });
      if (!res.ok) return [];
      const body = await res.json();
      const items: any[] = Array.isArray(body) ? body : (body?.items ?? body?.payload ?? []);
      return items
        .map((m) => ({
          matchId: String(m.matchId ?? m._id?.matchId ?? m.match_id ?? ''),
          elo: num(m.elo) ?? NaN,
          delta: num(m.elo_delta),
          at: num(m.date, m.created_at) ?? 0,
        }))
        .filter((m) => m.matchId && Number.isFinite(m.elo))
        .sort((a, b) => b.at - a.at)
        .map(({ matchId, elo, delta }) => ({ matchId, elo, delta }));
    } catch {
      return [];
    }
  }
}

/**
 * Sucht alle Bild-URLs unter Schlüsseln mit "frame" (z. B. non_animated_frame_large_url, animated_frame_large_url)
 * und nimmt die große Variante, bevorzugt die nicht animierte, die Faceit auch im Profil zeigt.
 */
export function pickFrameUrl(value: unknown): string {
  const found: { key: string; url: string }[] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 10 || v === null) return;
    if (typeof v === 'string') {
      if (/frame/i.test(key) && /^https:\/\/\S+\.(png|webp|gif|svg|apng)(\?\S*)?$/i.test(v)) found.push({ key: key.toLowerCase(), url: v });
      return;
    }
    if (typeof v !== 'object') return;
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) walk(child, Array.isArray(v) ? key : k, depth + 1);
  };
  walk(value, '', 0);
  const score = ({ key }: { key: string }) =>
    (key.includes('large') ? 2 : 0) + (!key.includes('animated') || /non_?animated|static/.test(key) ? 1 : 0);
  return found.sort((a, b) => score(b) - score(a))[0]?.url ?? '';
}

/** Beide Teams mit allen Spielern aus /matches/{id}/stats, das Team des Spielers zuerst, Spieler nach Kills. */
function scoreboardOf(round: any, playerId: string): ScoreboardTeam[] {
  const rounds = num(round?.round_stats?.Rounds) ?? roundsOfScore(round?.round_stats?.Score);
  const teams: ScoreboardTeam[] = (round?.teams ?? []).map((t: any) => ({
    name: String(t.team_stats?.Team ?? t.team_id ?? ''),
    score: num(t.team_stats?.['Final Score']),
    won: String(t.team_stats?.['Team Win']) === '1',
    players: (t.players ?? [])
      .map((p: any) => {
        const s = p.player_stats ?? {};
        return {
          playerId: String(p.player_id ?? ''),
          nickname: String(p.nickname ?? ''),
          kills: num(s['Kills']) ?? 0,
          deaths: num(s['Deaths']) ?? 0,
          assists: num(s['Assists']) ?? 0,
          kd: num(s['K/D Ratio']) ?? 0,
          adr: num(s['ADR']),
          hsPercent: num(s['Headshots %']) ?? 0,
          mvps: num(s['MVPs']),
          rating: rating1(num(s['Kills']) ?? 0, num(s['Deaths']) ?? 0, rounds, [
            num(s['Double Kills']) ?? 0, num(s['Triple Kills']) ?? 0, num(s['Quadro Kills']) ?? 0, num(s['Penta Kills']) ?? 0,
          ]),
        };
      })
      .sort((a: any, b: any) => b.kills - a.kills || b.kd - a.kd),
  }));
  const own = teams.findIndex((t) => t.players.some((p) => p.playerId === playerId));
  if (own > 0) teams.unshift(...teams.splice(own, 1));
  return teams;
}

/** Rohwerte eines Spielers auf einer Map, zum Zusammenzählen über mehrere Maps. */
interface PlayerTotals {
  playerId: string; nickname: string;
  kills: number; deaths: number; assists: number; headshots: number; hsKills: number;
  mvps: number | null; adrSum: number; adrRounds: number; rounds: number; multi: [number, number, number, number];
}

function totalsOf(p: any, rounds: number | null): PlayerTotals {
  const s = p.player_stats ?? {};
  const kills = num(s['Kills']) ?? 0, adr = num(s['ADR']), hs = num(s['Headshots']);
  return {
    playerId: String(p.player_id ?? ''), nickname: String(p.nickname ?? ''),
    kills, deaths: num(s['Deaths']) ?? 0, assists: num(s['Assists']) ?? 0,
    // Faceit liefert die Headshots als Zahl; fehlt sie, aus der Quote zurückrechnen
    headshots: hs ?? ((num(s['Headshots %']) ?? 0) * kills) / 100, hsKills: kills,
    mvps: num(s['MVPs']),
    adrSum: adr !== null && rounds ? adr * rounds : 0, adrRounds: adr !== null && rounds ? rounds : 0,
    // Fehlt sie auf einer Map, wird die Summe NaN und das Rating über alle Maps null (sonst wäre es zu hoch)
    rounds: rounds ?? Number.NaN,
    multi: [num(s['Double Kills']) ?? 0, num(s['Triple Kills']) ?? 0, num(s['Quadro Kills']) ?? 0, num(s['Penta Kills']) ?? 0],
  };
}

function addTotals(a: PlayerTotals, b: PlayerTotals): PlayerTotals {
  return {
    ...a, nickname: a.nickname || b.nickname,
    kills: a.kills + b.kills, deaths: a.deaths + b.deaths, assists: a.assists + b.assists,
    headshots: a.headshots + b.headshots, hsKills: a.hsKills + b.hsKills,
    mvps: a.mvps === null && b.mvps === null ? null : (a.mvps ?? 0) + (b.mvps ?? 0),
    adrSum: a.adrSum + b.adrSum, adrRounds: a.adrRounds + b.adrRounds, rounds: a.rounds + b.rounds,
    multi: [a.multi[0] + b.multi[0], a.multi[1] + b.multi[1], a.multi[2] + b.multi[2], a.multi[3] + b.multi[3]],
  };
}

function playerOf(t: PlayerTotals): ScoreboardPlayer {
  return {
    playerId: t.playerId, nickname: t.nickname, kills: t.kills, deaths: t.deaths, assists: t.assists,
    kd: Math.round((t.kills / Math.max(1, t.deaths)) * 100) / 100,
    // ADR nach Runden gewichtet, wie Faceit sie pro Map rechnet
    adr: t.adrRounds ? Math.round((t.adrSum / t.adrRounds) * 10) / 10 : null,
    hsPercent: t.hsKills ? Math.round((t.headshots / t.hsKills) * 100) : 0,
    mvps: t.mvps,
    rating: rating1(t.kills, t.deaths, t.rounds || null, t.multi),
  };
}

/**
 * Ein Match aus den Faceit-Stats. Faceit liefert pro Map einen Eintrag in `rounds` (Best-of-3 in Ligen = bis zu 3).
 * Bei einer Map wie bisher; bei mehreren gelten Ergebnis, Stats, Rating und Scoreboard für alle Maps zusammen
 * (Teampunkte = gewonnene Maps), und jede Map steht zusätzlich in `maps`.
 * `seriesWon`: Ergebnis aus der Match-Historie, falls bekannt (entscheidet z. B. ein 1:1 im Best-of-2).
 */
export function matchFromStats(stats: any, playerId: string, seriesWon: boolean | null): (MatchMapsUpdate & { nickname: string }) | null {
  const rounds: any[] = (stats.rounds ?? []).filter((r: any) => (r.teams ?? []).some((t: any) => (t.players ?? []).some((p: any) => p.player_id === playerId)));
  if (!rounds.length) return null;
  const maps = rounds.map((round) => {
    const players = (round.teams ?? []).flatMap((t: any) => t.players ?? []);
    const me = players.find((p: any) => p.player_id === playerId);
    const s = me.player_stats ?? {};
    const won = String(s['Result']) === '1';
    const scoreboard = scoreboardOf(round, playerId);
    const map: MatchMap = {
      map: String(round.round_stats?.Map ?? ''),
      score: ownScoreFirst(String(round.round_stats?.Score ?? ''), won),
      result: won ? 'W' : 'L',
      kills: num(s['Kills']) ?? 0, deaths: num(s['Deaths']) ?? 0, assists: num(s['Assists']) ?? 0,
      kd: num(s['K/D Ratio']) ?? 0, adr: num(s['ADR']), hsPercent: num(s['Headshots %']) ?? 0, mvps: num(s['MVPs']),
      rating: scoreboard.flatMap((t) => t.players).find((p) => p.playerId === playerId)?.rating ?? null,
      scoreboard,
      headshots: num(s['Headshots']) ?? Math.round(((num(s['Headshots %']) ?? 0) * (num(s['Kills']) ?? 0)) / 100),
      rounds: num(round.round_stats?.Rounds) ?? roundsOfScore(round.round_stats?.Score),
    };
    return { map, round, players, nickname: String(me.nickname ?? '') };
  });

  if (maps.length === 1) {
    const { map, players, nickname } = maps[0];
    const { scoreboard, rating, ...rest } = map;
    // Liefert Faceit nur eine Map einer Serie (z. B. Aufgabe), gilt trotzdem das Ergebnis der Serie
    return { nickname, ...rest, result: seriesWon === null ? rest.result : seriesWon ? 'W' : 'L', matchMvp: isTopFragger(players, playerId), scoreboard, rating, mapCount: 1, maps: undefined };
  }

  // Mehrere Maps: jeden Spieler über alle Maps zusammenzählen, Teams über ihre Spieler zuordnen
  const sides = new Map<string, { name: string; ids: Set<string>; mapsWon: number; totals: Map<string, PlayerTotals> }>();
  const ownKey = (id: string) => [...sides.entries()].find(([, side]) => side.ids.has(id))?.[0];
  for (const { round } of maps) {
    // Fehlt die Rundenzahl, aus dem Endstand der Map (z. B. "13 / 9")
    const roundCount = num(round.round_stats?.Rounds) ?? roundsOfScore(round.round_stats?.Score);
    for (const t of round.teams ?? []) {
      const ids = (t.players ?? []).map((p: any) => String(p.player_id ?? ''));
      const key = ids.map(ownKey).find(Boolean) ?? String(t.team_id ?? sides.size);
      const side = sides.get(key) ?? { name: String(t.team_stats?.Team ?? t.team_id ?? ''), ids: new Set<string>(), mapsWon: 0, totals: new Map() };
      sides.set(key, side);
      if (String(t.team_stats?.['Team Win']) === '1') side.mapsWon += 1;
      for (const p of t.players ?? []) {
        const line = totalsOf(p, roundCount);
        side.ids.add(line.playerId);
        const before = side.totals.get(line.playerId);
        side.totals.set(line.playerId, before ? addTotals(before, line) : line);
      }
    }
  }
  const all = [...sides.values()];
  const ownSide = all.find((side) => side.ids.has(playerId))!;
  const otherWon = Math.max(0, ...all.filter((side) => side !== ownSide).map((side) => side.mapsWon));
  const won = seriesWon ?? ownSide.mapsWon > otherWon;
  const scoreboard: ScoreboardTeam[] = all.map((side) => ({
    name: side.name,
    score: side.mapsWon,
    won: side === ownSide ? won : !won && side.mapsWon === otherWon,
    players: [...side.totals.values()].map(playerOf).sort((a, b) => b.kills - a.kills || b.kd - a.kd),
  }));
  const ownIndex = all.indexOf(ownSide);
  if (ownIndex > 0) scoreboard.unshift(...scoreboard.splice(ownIndex, 1));
  const me = scoreboard[0].players.find((p) => p.playerId === playerId)!;
  const top = Math.max(...scoreboard.flatMap((t) => t.players.map((p) => p.kills)));
  return {
    nickname: maps.map((m) => m.nickname).find(Boolean) ?? '',
    result: won ? 'W' : 'L',
    map: maps.map((m) => m.map.map).join(','),
    score: `${ownSide.mapsWon} / ${otherWon}`,
    kills: me.kills, deaths: me.deaths, assists: me.assists, kd: me.kd, adr: me.adr, hsPercent: me.hsPercent, mvps: me.mvps,
    matchMvp: me.kills >= top,
    scoreboard,
    rating: me.rating,
    headshots: Math.round(ownSide.totals.get(playerId)?.headshots ?? 0),
    // Runden aller Maps; fehlt sie auf einer Map, unbekannt
    rounds: maps.every((m) => m.map.rounds != null) ? maps.reduce((sum, m) => sum + m.map.rounds!, 0) : null,
    mapCount: maps.length,
    maps: maps.map((m) => m.map),
  };
}

/** Wer die Serie gewonnen hat, aus der Match-Historie (results.winner = faction1/faction2); null = unbekannt. */
function ownWonSeries(m: any, playerId: string): boolean | null {
  const winner = m?.results?.winner;
  if (!winner) return null;
  // Historie: teams.factionX.players, Match-Details: teams.factionX.roster
  const faction = Object.entries(m.teams ?? {}).find(([, t]: [string, any]) => [...(t?.players ?? []), ...(t?.roster ?? [])].some((p: any) => p.player_id === playerId))?.[0];
  return faction ? faction === winner : null;
}

/** Match-MVP: meiste Kills aller Spieler im Match, Gleichstand zählt mit. */
function isTopFragger(players: any[], playerId: string): boolean {
  const kills = (p: any) => num(p.player_stats?.['Kills']) ?? 0;
  const me = players.find((p) => p.player_id === playerId);
  return !!me && players.every((p) => kills(p) <= kills(me));
}

function isFinished(m: any): boolean {
  return !m.status || String(m.status).toUpperCase() === 'FINISHED';
}

/** Elo gibt es nur im Matchmaking; Hubs, Turniere (championship), Ligen und Customs laufen ohne Elo. */
function isRanked(m: any): boolean {
  return !m.competition_type || String(m.competition_type).toLowerCase() === 'matchmaking';
}

/** Faceit liefert den Endstand als "Team 1 / Team 2". Wir zeigen ihn aus Sicht des Spielers: eigene Runden zuerst. */
function ownScoreFirst(score: string, won: boolean): string {
  const rounds = score.split('/').map((p) => Number.parseInt(p.trim(), 10));
  if (rounds.length !== 2 || rounds.some(Number.isNaN)) return score;
  const [high, low] = [Math.max(...rounds), Math.min(...rounds)];
  return won ? `${high} / ${low}` : `${low} / ${high}`;
}
