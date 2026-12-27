import { expect, it, vi } from "vitest";
import type { PlayerSummary } from "../../types/dto/index.js";
import { qualified } from "../leaders/service.js";
import { addBox, categories, finish, type Dataset } from "./builder.js";
import { createRuntimeEnv } from "../../config/env.js";
import { createNbaApiClient } from "../../nba-client/client.js";
import { MemoryCache } from "../../cache/memoryCache.js";
import { getCurrentSeason } from "../../config/season.js";
import { records, updateRecords } from "./service.js";

it("excludes Edwards (4 GP) and Leonard (2 GP) and rounds the 70% threshold up", () => {
  const players = [4, 2, 21, 22].map((gamesPlayed) => ({
    team: { teamId: 1 },
    averages: { gamesPlayed },
  })) as PlayerSummary[];
  expect(qualified(players, [{ teamId: 1, wins: 23, losses: 8 }])).toEqual([players[3]]);
  expect(qualified(players, [])).toHaveLength(4);
});

it("ranks only complete finals once and flags a new record without changing history", () => {
  const data: Dataset = { season: "2026-27", updatedAt: "", players: {}, teams: {}, finals: {} };
  const history = { PTS: [{ value: 100 }] };
  const sides = ["BOS", "NY"].map((abbreviation, i) => ({ team: { abbreviation }, score: String(101 - i) }));
  const box = {
    header: {
      id: "42",
      season: { type: 2, year: 2027 },
      competitions: [
        {
          date: "2026-12-25T02:00:00Z",
          status: { type: { completed: true } },
          competitors: sides,
        },
      ],
    },
    boxscore: {
      players: sides.map(({ team, score }) => ({
        team,
        statistics: [
          {
            labels: categories,
            athletes: [
              {
                athlete: { id: "123", displayName: team.abbreviation },
                stats: categories.map((k) => (k === "PTS" ? score : k === "FG" ? "12-20" : "1")),
              },
            ],
          },
        ],
      })),
    },
  };
  expect(addBox(data, { ...box, header: { ...box.header, gameNote: "NBA Cup Championship" } }, history)).toBe(
    false,
  );
  expect(addBox(data, box, history)).toBe(true);
  expect(addBox(data, box, history)).toBe(false);
  finish(data);
  expect(data.players.PTS[0]).toMatchObject({
    espnAthleteId: "123",
    value: 101,
    newRecord: true,
    date: "2026-12-24",
  });
  expect(data.players.FG[0].value).toBe(12);
  expect(data.teams.combined[0].value).toBe(201);
  expect(history.PTS[0].value).toBe(100);
});

it("serves six historical top tens without a provider", async () => {
  const { data } = await records();
  expect(Object.keys(data.history)).toHaveLength(6);
  for (const rows of Object.values(data.history)) expect(rows).toHaveLength(10);
});

it("keeps calendar scores through a box outage and avoids unchanged KV writes", async () => {
  let saved: string | null = null;
  const kv = {
    async get<T>() {
      return saved ? (JSON.parse(saved) as T) : null;
    },
    put: vi.fn(async (_key: string, value: string) => {
      saved = value;
    }),
  };
  const client = createNbaApiClient();
  const year = getCurrentSeason().slice(0, 4);
  client.getEspnScoreboardByDate = vi.fn().mockResolvedValue({
    events: [
      {
        id: "401000001",
        date: year + "-11-01T22:00Z",
        season: { type: 2 },
        competitions: [
          {
            competitors: [
              { team: { abbreviation: "BOS" }, score: "110", homeAway: "home" },
              { team: { abbreviation: "LAL" }, score: "99", homeAway: "away" },
            ],
            status: { type: { state: "post", completed: true } },
          },
        ],
      },
    ],
  });
  client.getEspnGameSummary = vi.fn().mockRejectedValue(new Error("timeout"));
  const deps = { client, cache: new MemoryCache(), runtimeEnv: createRuntimeEnv({ NBA_CACHE: kv }) };
  await updateRecords(deps);
  await updateRecords(deps);
  expect(kv.put).toHaveBeenCalledTimes(1);
  expect(client.getEspnGameSummary).toHaveBeenCalledTimes(2);
  expect((await records(kv)).meta.stale).toBe(true);
});

it("maps ESPN aliases and historic franchises and enriches old v1 snapshots", async () => {
  const { data } = await records({
    get: async () => ({
      season: getCurrentSeason(),
      updatedAt: "2026-12-07",
      players: { PTS: [{ player: "Scottie Barnes", gameId: "401937104", team: "TOR", opponent: "SA" }] },
      teams: { wins: [{ team: "TOR" }] },
      finals: {
        a: { date: "2026-12-04", scores: { TOR: 101, SA: 100 } },
        b: { date: "2026-12-07", scores: { TOR: 110, CHA: 100 } },
      },
    }),
  } as unknown as Parameters<typeof records>[0]);
  expect(data.teamMediaByCode.SA?.name).toBe("San Antonio Spurs");
  expect(data.teamMediaByCode.PHW?.code).toBe("GSW");
  expect(data.teams.wins[0]).toMatchObject({ startDate: "2026-12-04", date: "2026-12-07", value: 2 });
  if (getCurrentSeason() === "2026-27") expect(data.players.PTS[0].espnAthleteId).toBe("4433134");
});
