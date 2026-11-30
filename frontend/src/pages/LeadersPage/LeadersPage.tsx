import { useQuery } from "@tanstack/react-query";
import { DataStamp, ErrorState, LoadingState, PageHeader } from "../../components/common/States";
import { LeaderPanel } from "../../components/cards/LeaderPanel";
import { apiGet } from "../../lib/api";
import type { LeadersResponse } from "../../lib/types";
import { EmptyState } from "../../components/common/States";
import "./LeadersPage.css";

export function LeadersPage() {
  const query = useQuery({
    queryKey: ["leaders"],
    queryFn: () => apiGet<LeadersResponse>("/api/leaders?limit=10")
  });

  if (query.error && !query.data) {
    return <ErrorState message={query.error.message} />;
  }

  if (query.isLoading) {
    return <LoadingState label="Sto caricando i leader statistici..." />;
  }

  if (!query.data) {
    return <EmptyState label="Leader statistici non disponibili." />;
  }

  return (
    <>
      <PageHeader
        title="Leader statistici"
        description="Top 10 stagionale per punti, rimbalzi, assist, rubate, stoppate e triple."
      />
      {query.error ? <ErrorState message={query.error.message} /> : null}
      <DataStamp updatedAt={query.data.meta.updatedAt} stale={query.data.meta.stale} />
      <div className="grid-3">
        {query.data.data.categories.map((category) => (
          <LeaderPanel key={category.key} category={category} />
        ))}
      </div>
    </>
  );
}
