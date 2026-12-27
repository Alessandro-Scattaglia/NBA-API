const fs = require("fs");
fs.mkdirSync("scripts/.records-cache", { recursive: true });
async function pool(items, fn) {
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (items.length) {
        let i = items.shift();
        try {
          await fn(i);
        } catch (e) {
          console.error(i, e.message);
          process.exitCode = 1;
        }
      }
    }),
  );
}
async function read(id, path) {
  let file = "scripts/.records-cache/" + id + ".json";
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file));
  let r = await fetch("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/" + path, {
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Error(String(r.status));
  let j = await r.json();
  fs.writeFileSync(file, JSON.stringify(j));
  return j;
}
(async () => {
  let ids = [];
  await pool(
    Array.from({ length: 73 }, (_, i) =>
      new Date(Date.UTC(2026, 9, 16 + i)).toISOString().slice(0, 10).replaceAll("-", ""),
    ),
    async (d) => {
      let j = await read(d, "scoreboard?dates=" + d);
      ids.push(
        ...j.events
          .filter(
            (e) =>
              e.season.type === 2 &&
              e.status.type.completed &&
              !e.competitions[0].notes?.some((n) => /NBA Cup Championship/i.test(n.headline)),
          )
          .map((e) => e.id),
      );
    },
  );
  console.log(ids.length);
  await pool([...ids], (id) => read(id, "summary?event=" + id));
  return ids;
})().then(build);
async function build(ids) {
  if (process.exitCode) throw Error("Incomplete download; rerun before updating the seed");
  const { addBox, finish } = await import("../backend/src/modules/records/builder.ts");
  const dir = "backend/src/modules/records/";
  const history = JSON.parse(fs.readFileSync(dir + "history.json"));
  const data = { season: "2026-27", players: {}, teams: {}, finals: {} };
  for (const file of ids.sort().map((id) => id + ".json")) {
    if (!addBox(data, JSON.parse(fs.readFileSync("scripts/.records-cache/" + file)), history))
      throw Error("Incomplete box " + file);
  }
  finish(data);
  console.log(Object.keys(data.finals).length, data.players.PTS?.[0]);
  fs.writeFileSync(dir + "seed.json", JSON.stringify(data));
}
