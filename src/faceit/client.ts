import { rating1, type EloAfterMatch, type MatchDetails, type MatchRecord, type PlayerSnapshot, type ScoreboardTeam, type StatsSource } from './types.ts';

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
      }
      if (items.length < pageSize) break;
    }
    return { matches, wins, ...(await this.statsOf(playerId, ids)) };
  }

  /**
   * K/D, HS % und ADR über genau diese Matches. Die Stats pro Match kommen seitenweise (neueste zuerst)
   * von /players/{id}/games/cs2/stats; gezählt werden nur die übergebenen Matches.
   */
  private async statsOf(playerId: string, ids: Set<string>): Promise<Pick<MatchRecord, 'kd' | 'hsPercent' | 'adr'>> {
    const none = { kd: null, hsPercent: null, adr: null };
    if (!ids.size) return none;
    const pageSize = 100;
    let kills = 0, deaths = 0, hsSum = 0, adrSum = 0, adrWeight = 0, found = 0;
    try {
      for (let offset = 0; offset < 2000 && found < ids.size; offset += pageSize) {
        const page = await this.get<any>(`/players/${playerId}/games/${GAME}/stats?offset=${offset}&limit=${pageSize}`);
        const items: any[] = page.items ?? [];
        for (const item of items) {
          const s = item.stats ?? item;
          if (!ids.has(String(s['Match Id'] ?? ''))) continue;
          found += 1;
          kills += num(s['Kills']) ?? 0;
          deaths += num(s['Deaths']) ?? 0;
          hsSum += num(s['Headshots %']) ?? 0;
          const adr = num(s['ADR']);
          if (adr !== null) {
            // ADR nach Runden gewichtet, damit kurze Matches nicht genauso zählen wie lange
            const rounds = num(s['Rounds']) ?? 1;
            adrSum += adr * rounds;
            adrWeight += rounds;
          }
        }
        if (items.length < pageSize) break;
      }
    } catch {
      return none;
    }
    if (!found) return none;
    return {
      kd: Math.round((kills / Math.max(1, deaths)) * 100) / 100,
      hsPercent: Math.round(hsSum / found),
      adr: adrWeight ? Math.round((adrSum / adrWeight) * 10) / 10 : null,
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
      const round = stats.rounds?.[0];
      const players = (round?.teams ?? []).flatMap((t: any) => t.players ?? []);
      const me = players.find((p: any) => p.player_id === playerId);
      if (!round || !me) continue;
      const s = me.player_stats ?? {};
      const scoreboard = scoreboardOf(round, playerId);
      results.push({
        matchId: m.match_id,
        playerId,
        nickname: me.nickname,
        finishedAt: new Date((num(m.finished_at) ?? Date.now() / 1000) * 1000).toISOString(),
        result: String(s['Result']) === '1' ? 'W' : 'L',
        map: String(round.round_stats?.Map ?? ''),
        score: ownScoreFirst(String(round.round_stats?.Score ?? ''), String(s['Result']) === '1'),
        kills: num(s['Kills']) ?? 0,
        deaths: num(s['Deaths']) ?? 0,
        assists: num(s['Assists']) ?? 0,
        kd: num(s['K/D Ratio']) ?? 0,
        adr: num(s['ADR']),
        hsPercent: num(s['Headshots %']) ?? 0,
        mvps: num(s['MVPs']),
        matchMvp: isTopFragger(players, playerId),
        ranked: isRanked(m),
        url: String(m.faceit_url ?? '').replace('{lang}', 'de'),
        scoreboard,
        rating: scoreboard.flatMap((t) => t.players).find((p) => p.playerId === playerId)?.rating ?? null,
      });
    }
    return results;
  }

  async fetchMatchMvp(matchId: string, playerId: string): Promise<boolean | null> {
    const stats = await this.get<any>(`/matches/${matchId}/stats`);
    const players = (stats.rounds?.[0]?.teams ?? []).flatMap((t: any) => t.players ?? []);
    return players.some((p: any) => p.player_id === playerId) ? isTopFragger(players, playerId) : null;
  }

  async fetchScoreboard(matchId: string, playerId: string): Promise<ScoreboardTeam[] | null> {
    const stats = await this.get<any>(`/matches/${matchId}/stats`);
    const round = stats.rounds?.[0];
    return round ? scoreboardOf(round, playerId) : null;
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
  const rounds = num(round?.round_stats?.Rounds);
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
