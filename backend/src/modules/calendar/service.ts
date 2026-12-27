import type { ApiEnvelope, CalendarResponse, GameSummary } from "../../types/dto/index.js";
import { getCurrentSeason, seasonEndDate, seasonStartDate } from "../../config/season.js";
import { loadCalendarRange } from "../shared/datasets.js";
import { getItalianDate } from "../../utils/date.js";
import { toEnvelope } from "../shared/envelope.js";
import type { ServiceDeps } from "../shared/types.js";

interface CalendarFilters {
  from?: string;
  to?: string;
  teamId?: number;
  status?: string;
  phase?: string;
}

export function createCalendarService(deps: ServiceDeps) {
  return {
    async getCalendar(filters: CalendarFilters): Promise<ApiEnvelope<CalendarResponse>> {
      const state = await loadCalendarRange(deps, filters.from, filters.to, false, true);

      const items = state.value.filter((game) => {
        const matchesTeam =
          !filters.teamId ||
          game.homeTeam.teamId === filters.teamId ||
          game.awayTeam.teamId === filters.teamId;
        const matchesStatus = !filters.status || game.status === filters.status;
        const matchesPhase = !filters.phase || game.phase === filters.phase;

        return matchesTeam && matchesStatus && matchesPhase;
      });

      const season = getCurrentSeason();
      const rangeStart = items[0] ? getItalianDate(items[0].dateTimeUtc) : filters.from ?? seasonStartDate(season);
      const rangeEnd = items.at(-1) ? getItalianDate(items.at(-1)!.dateTimeUtc) : filters.to ?? seasonEndDate(season);

      return toEnvelope(
        {
          season,
          from: rangeStart,
          to: rangeEnd,
          total: items.length,
          items
        },
        state.updatedAt,
        state.stale,
        ["ESPN scoreboard", "NBA Stats schedule", "NBA live"],
        state.partial ? { dataStatus: "partial" } : {}
      );
    }
  };
}
