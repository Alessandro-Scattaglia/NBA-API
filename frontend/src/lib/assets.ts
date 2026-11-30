export function buildPlayerHeadshotUrl(playerId: number) {
  return `https://ak-static.cms.nba.com/wp-content/uploads/headshots/nba/latest/260x190/${playerId}.png`;
}

export function normalizeNbaImageUrl(src: string) {
  const teamId = src.match(/^https:\/\/cdn\.nba\.com\/logos\/nba\/(\d+)\/(?:global|primary)\/[LD]\/logo\.svg$/)?.[1];
  if (teamId) {
    return `https://ak-static.cms.nba.com/wp-content/uploads/logos/nba/${teamId}/primary/L/logo.svg`;
  }
  const playerId = src.match(/^https:\/\/cdn\.nba\.com\/headshots\/nba\/latest\/\d+x\d+\/(\d+)\.png$/)?.[1];
  return playerId ? buildPlayerHeadshotUrl(Number(playerId)) : src;
}
