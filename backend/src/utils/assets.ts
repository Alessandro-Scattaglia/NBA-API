export function buildTeamLogoUrl(teamId: number) {
  return `https://ak-static.cms.nba.com/wp-content/uploads/logos/nba/${teamId}/primary/L/logo.svg`;
}

export function buildPlayerHeadshotUrl(playerId: number) {
  return `https://ak-static.cms.nba.com/wp-content/uploads/headshots/nba/latest/260x190/${playerId}.png`;
}
