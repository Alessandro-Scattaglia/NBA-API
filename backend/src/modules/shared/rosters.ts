import { z } from "zod";
import { cache } from "../../cache/memoryCache.js";
import { getCurrentSeason, TTL } from "../../config/season.js";
import { TEAM_DIRECTORY, getTeamIdentityByCode } from "../../config/teams.js";
import { mapStatsRows } from "../../utils/stats.js";
import { buildPlayerHeadshotUrl } from "../../utils/assets.js";
import type { PlayerSummary, TeamIdentity } from "../../types/dto/index.js";
import type { ServiceDeps } from "./types.js";

const athleteSchema = z.object({
  id: z.coerce.number().int().positive(),
  fullName: z.string().trim().min(1),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  jersey: z.string().optional(),
  displayHeight: z.string().optional(),
  displayWeight: z.string().optional(),
  dateOfBirth: z.string().optional(),
  position: z.object({ abbreviation: z.string() }).optional(),
  headshot: z.object({ href: z.string() }).optional()
});

const rosterSchema = z.object({
  team: z.object({ abbreviation: z.string() }),
  athletes: z.array(athleteSchema).min(1)
});

const optionalMetric = z.number().finite().nonnegative().nullish();
const contentRosterSchema = z.object({
  results: z.object({
    roster: z.array(z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1),
      firstName: z.string().nullish(),
      lastName: z.string().nullish(),
      teamId: z.coerce.number().int().nonnegative(),
      number: z.string().nullish(),
      positionAbbreviation: z.string().nullish(),
      height: z.string().nullish(),
      weight: z.string().nullish(),
      stats: z.object({
        season: z.object({
          games: z.number().int().nonnegative().nullish(),
          ppg: optionalMetric,
          rpg: optionalMetric,
          apg: optionalMetric,
          spg: optionalMetric
        }).nullish()
      }).nullish()
    })).min(1)
  })
});

function mapContentRoster(payload: unknown, team: TeamIdentity): PlayerSummary[] {
  const roster = contentRosterSchema.parse(payload).results.roster.filter((player) => {
    if (player.teamId === 0) {
      console.warn(`[rosters] Excluding unassigned NBA content player ${player.id} from ${team.code}`);
      return false;
    }
    if (player.teamId !== team.teamId) throw new Error(`NBA content roster team mismatch for ${team.code}`);
    return true;
  });
  if (!roster.length) throw new Error(`Empty NBA content roster for ${team.code}`);
  return roster.map((player) => {
    const stats = player.stats?.season;
    return {
      playerId: player.id,
      fullName: player.name,
      firstName: player.firstName ?? player.name.split(/\s+/)[0],
      lastName: player.lastName ?? player.name.split(/\s+/).slice(1).join(" "),
      team: { teamId: team.teamId, name: team.name, code: team.code, logo: team.logo },
      headshot: buildPlayerHeadshotUrl(player.id),
      jersey: player.number || null,
      position: player.positionAbbreviation || null,
      height: player.height || null,
      weight: player.weight || null,
      averages: stats && Object.values(stats).some((value) => typeof value === "number") ? {
        gamesPlayed: stats.games ?? null,
        minutes: null,
        points: stats.ppg ?? null,
        rebounds: stats.rpg ?? null,
        assists: stats.apg ?? null,
        steals: stats.spg ?? null,
        blocks: null,
        threesMade: null,
        fgPct: null,
        threePct: null,
        ftPct: null
      } : null
    };
  });
}

export async function loadEspnRoster(deps: ServiceDeps, teamId: number, forceRefresh = false) {
  const key = `espn-roster:${getCurrentSeason()}:${teamId}`;
  const loader = async () => {
    if (!deps.client.getEspnRoster) throw new Error("ESPN roster endpoint is unavailable.");
    const roster = rosterSchema.parse(await deps.client.getEspnRoster(teamId));
    if (getTeamIdentityByCode(roster.team.abbreviation)?.teamId !== teamId) {
      throw new Error(`Roster team mismatch for NBA team ${teamId}`);
    }
    return roster;
  };
  const store = deps.cache ?? cache;
  return forceRefresh
    ? store.refresh(key, TTL.stats, loader, undefined, undefined, false)
    : store.getOrLoad(key, TTL.stats, loader, false, undefined, undefined, false);
}

export async function loadCurrentRosters(deps: ServiceDeps, forceRefresh = false) {
  const players: PlayerSummary[] = [];
  for (let index = 0; index < TEAM_DIRECTORY.length; index += 5) {
    const batch = await Promise.all(TEAM_DIRECTORY.slice(index, index + 5).map(async (team) => {
      const key = `nba-roster:${getCurrentSeason()}:${team.teamId}`;
      const loader = async () => {
        if (deps.client.getNbaContentRoster) {
          try {
            return mapContentRoster(await deps.client.getNbaContentRoster(team.teamId), team);
          } catch (error) {
            console.warn(`[rosters] NBA content unavailable for ${team.code}`, error instanceof Error ? error.message : error);
          }
        }
        const rows = mapStatsRows<Record<string, unknown>>(await deps.client.getCommonTeamRoster(team.teamId), "CommonTeamRoster");
        if (!rows.length) throw new Error(`Empty official roster for ${team.code}`);
        return rows.map((row): PlayerSummary => {
          const playerId = Number(row.PLAYER_ID);
          const fullName = String(row.PLAYER ?? "").trim();
          if (!Number.isInteger(playerId) || playerId <= 0 || !fullName || Number(row.TeamID) !== team.teamId) {
            throw new Error(`Invalid official roster identity for ${team.code}`);
          }
          const parts = fullName.split(/\s+/);
          return {
            playerId, firstName: parts[0], lastName: parts.slice(1).join(" "), fullName,
            team: { teamId: team.teamId, name: team.name, code: team.code, logo: team.logo },
            headshot: buildPlayerHeadshotUrl(playerId),
            jersey: String(row.NUM ?? "") || null,
            position: String(row.POSITION ?? "") || null,
            height: String(row.HEIGHT ?? "") || null,
            weight: String(row.WEIGHT ?? "") || null,
            averages: null
          };
        });
      };
      const store = deps.cache ?? cache;
      const state = forceRefresh
        ? await store.refresh(key, TTL.stats, loader, undefined, undefined, false)
        : await store.getOrLoad(key, TTL.stats, loader, false, undefined, undefined, false);
      return state.value;
    }));
    players.push(...batch.flat());
  }
  const teamByPlayerId = new Map<number, number>();
  for (const player of players) {
    if (teamByPlayerId.has(player.playerId)) {
      throw new Error(`Duplicate official roster identity ${player.playerId}`);
    }
    teamByPlayerId.set(player.playerId, player.team!.teamId);
  }
  return players;
}
