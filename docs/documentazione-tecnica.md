# NBA Dashboard - Documentazione tecnica

Aggiornata al codice verificato il **30 novembre 2026**. Descrive il comportamento
implementato; non certifica un deploy o la disponibilita' futura dei provider.

## Indice

1. [Scopo e perimetro](#1-scopo-e-perimetro)
2. [Installazione e comandi](#2-installazione-e-comandi)
3. [Configurazione backend](#3-configurazione-backend)
4. [Confini HTTP e gestione errori](#4-confini-http-e-gestione-errori)
5. [Stack e architettura](#5-stack-e-architettura)
6. [Stagioni e fasi](#6-stagioni-e-fasi)
7. [Cache e aggiornamento](#7-cache-e-aggiornamento)
8. [Client HTTP e fonti esterne](#8-client-http-e-fonti-esterne)
9. [Riferimento API](#9-riferimento-api)
10. [Modello dati](#10-modello-dati)
11. [Servizi applicativi](#11-servizi-applicativi)
12. [Frontend](#12-frontend)
13. [Build e distribuzione](#13-build-e-distribuzione)
14. [Test e controlli](#14-test-e-controlli)
15. [Diagnosi e manutenzione](#15-diagnosi-e-manutenzione)
16. [Sicurezza e limiti](#16-sicurezza-e-limiti)
17. [Manutenzione dei contratti](#17-manutenzione-dei-contratti)
18. [Riferimenti e glossario](#18-riferimenti-e-glossario)

## 1. Scopo e perimetro

Monorepo npm con backend Hono su Cloudflare Workers e frontend React/Vite
su GitHub Pages. L'applicazione consulta fonti gratuite NBA ed ESPN, senza
API key o servizi a pagamento. Non funziona offline.

Non usa Express, un processo Node HTTP persistente o un database applicativo.
La cache condivisa usa Cloudflare KV; L1 e cache browser restano in memoria.

## 2. Installazione e comandi

Servono Node.js **22.12+**, npm **10+** e accesso HTTPS alle fonti.
Node 20 non e' sufficiente per Wrangler.

```powershell
npm install
npm run dev
```

Installare le dipendenze al primo setup o quando i manifest/lockfile cambiano.
Lo script root avvia entrambi i workspace con `concurrently --kill-others-on-fail`.
Frontend: `http://127.0.0.1:5173`; backend Wrangler: `http://127.0.0.1:4001`.

| Comando | Comportamento |
| --- | --- |
| `npm run dev` | Avvio locale dei due workspace |
| `npm run test` | Vitest backend, poi frontend |
| `npm run typecheck` | Typecheck di entrambi i workspace |
| `npm run build` | Build TypeScript backend, poi TypeScript/Vite frontend |
| `npm run deploy --workspace backend` | Pubblicazione Worker con Wrangler |
| `npm run preview --workspace frontend` | Preview del bundle frontend |
| `npm run lint` | Solo messaggi: nessun linter configurato |

In PowerShell usare `npm.cmd`/`npx.cmd` se la policy blocca gli script `.ps1`.

## 3. Configurazione backend

[`env.ts`](../backend/src/config/env.ts) converte i binding Worker in `RuntimeEnv`.
La configurazione del deploy e' in [`wrangler.toml`](../backend/wrangler.toml).

| Binding | Default / uso |
| --- | --- |
| `NBA_STATS_BASE_URL` | `https://stats.nba.com/stats` |
| `NBA_CDN_BASE_URL` | `https://cdn.nba.com` |
| `NBA_LIVE_BASE_URL` | `https://cdn.nba.com/static/json/liveData` |
| `NBA_REQUEST_TIMEOUT_MS` | `6000`, timeout per tentativo |
| `NBA_REQUEST_RETRIES` | `1`, retry oltre al tentativo iniziale |
| `NBA_CACHE` | Namespace KV condiviso |
| `FRONTEND_ORIGIN` | Origine GitHub Pages consentita da CORS |
| `NBA_SEASON` | Letto nel runtime, non e' un override storico end-to-end |
| `NBA_ALLOW_INSECURE_TLS` | Flag diagnostico, disabilitato per default |

La porta locale e' impostata da `wrangler dev --port 4001`, non da un binding
`PORT`. Non sostituire gli ID KV esistenti per un normale aggiornamento.
Non abilitare workaround TLS insicuri in produzione.

## 4. Confini HTTP e gestione errori

[`app.ts`](../backend/src/app.ts) crea Hono e monta le rotte sotto `/api`.
CORS consente `FRONTEND_ORIGIN`, `http://127.0.0.1:5173` e
`http://localhost:5173`. Non sono implementate autenticazione e autorizzazione.

Gli schemi di ID e filtri usano Zod e assegnano HTTP 400 agli input non validi.
La validazione della stagione non assegna ancora uno status uniforme; le date
del calendario non hanno una validazione semantica completa nella rotta.

Teams, dettaglio squadra, players, standings, playoffs, calendar e leaders
restituiscono 503 con `{ error: string }` se il caricamento fallisce senza
dati utilizzabili, preservando gli errori gia' classificati come 4xx.
Non producono piu' directory con record sintetici o liste vuote di successo
per mascherare un guasto provider.

Il gestore generale conserva lo status dell'errore quando presente, riconosce
`not found` e altrimenti usa 500. Il JSON contiene `{ error, status }`,
senza stack trace. Non tutte le rotte convertono gli errori provider in 503:
i dettagli giocatore/partita e Insights possono propagare errori al gestore.

## 5. Stack e architettura

Le dipendenze effettive sono definite nei manifest [backend](../backend/package.json)
e [frontend](../frontend/package.json): Hono, Zod, React, React Router,
TanStack Query, Vite, TypeScript, Wrangler e Vitest.

```mermaid
flowchart LR
    Browser[React e TanStack Query] --> API[Proxy Vite oppure Worker pubblico]
    API --> Router[Hono]
    Router --> Services[Servizi applicativi]
    Services --> Datasets[Dataset e roster]
    Datasets --> L1[Cache in memoria]
    L1 --> KV[Cloudflare KV]
    Datasets --> Client[Client HTTP]
    Client --> NBA[NBA Stats e CDN]
    Client --> ESPN[ESPN]
    Cron[Cron Worker] --> Services
```

- [`index.ts`](../backend/src/index.ts): entry point `fetch` e `scheduled`.
- [`services.ts`](../backend/src/modules/services.ts): composizione dei servizi.
- [`datasets.ts`](../backend/src/modules/shared/datasets.ts): loader e mapping.
- [`rosters.ts`](../backend/src/modules/shared/rosters.ts): roster ufficiali
  e cache dei roster ESPN per arricchimenti.
- [`scheduled.ts`](../backend/src/scheduled.ts): aggiornamenti pianificati.

L'app conserva le istanze dei servizi per i binding del Worker e passa
`cache.waitForRefreshes()` a `executionCtx.waitUntil`.
Non esistono `server.ts`, warmup Express o timer Node di bootstrap.
Client, servizi e cache iniettabili permettono test con dipendenze simulate.

## 6. Stagioni e fasi

[`season.ts`](../backend/src/config/season.ts) calcola la stagione dalla data UTC:
il cambio anno sportivo avviene a ottobre. `validateSeason` controlla formato
`YYYY-YY` e consecutivita' degli anni.

`getSeasonPhase` distingue preseason, regular season, NBA Cup, play-in, playoff
e offseason con soglie temporali. Non consulta un calendario ufficiale delle
fasi; anche alcune date postseason sono derivate dal codice.

La UI non espone selezione storica. `/api/seasons` elenca solo la stagione
corrente. `season` nelle query viene validata dove previsto, ma non propagata
come selezione storica ai servizi. Anche `NBA_SEASON` nel runtime non sostituisce
le chiamate a `getCurrentSeason()` usate dal client e dai dataset.

Health e `data.phase` delle rotte seasons riportano ancora `regular-season`;
i metadati seasons usano invece `getSeasonPhase`. Non confondere questi campi.

## 7. Cache e aggiornamento

[`MemoryCache`](../backend/src/cache/memoryCache.ts) mantiene valori, timestamp,
scadenza di freschezza e caricamenti in corso.

1. Un dato fresco viene restituito subito.
2. Un dato scaduto, quando stale e' consentito, viene restituito subito e
   aggiornato in background.
3. Caricamenti concorrenti della stessa chiave sono deduplicati, anche a freddo.
4. Errori o nuovi valori rifiutati dal validatore non sovrascrivono lo snapshot.
5. Senza dato utilizzabile il loader deve riuscire, altrimenti propaga l'errore.

| TTL | Durata |
| --- | --- |
| `live` | 30 secondi |
| `standings` | 2 minuti |
| `stats` | 10 minuti |
| `calendar` | 10 minuti |
| `profile` | 12 ore |

La retention KV predefinita e' sette giorni, distinta dal TTL di freschezza.
L1 non ha un'eviction periodica; il riavvio azzera L1 ma non il namespace KV.
Le chiavi dipendono dal loader: non tutte sono isolate per stagione.

I servizi HTTP non abilitano le scritture KV dei dataset. I Cron creano servizi
con `allowKvPut=true`; il confronto delle firme evita scritture di contenuti
identici. Errori KV vengono registrati senza scartare dati provider utilizzabili.

I singoli roster e le partite recenti passano `persist=false`: niente letture
o scritture KV. `getCached(key, false)` consulta esclusivamente L1.

`loadRecentGames(deps, 7)` usa oggi e i sei giorni precedenti in `Europe/Rome`.
La chiave `espn-recent-games:v3:7` consente di conservare dati pertinenti anche
dopo mezzanotte: la freschezza viene invalidata e i risultati fuori finestra
vengono esclusi prima della restituzione. Il dato stale non diventa una finestra
di sette partite.

I Cron configurati sono: ogni 2 minuti per scoreboard/risultati, ogni 6 ore
per calendario e ogni giorno per dataset stagionali. Le sincronizzazioni
confrontano le variazioni prima di aggiornare i dati dipendenti.

## 8. Client HTTP e fonti esterne

[`client.ts`](../backend/src/nba-client/client.ts) usa `fetch`, `AbortController`
e parsing JSON. I retry riguardano HTTP 408, 429, 5xx ed errori di rete/abort;
il backoff e' `300 * numeroRetry` millisecondi.
Il timeout e' per tentativo, non per l'intera richiesta applicativa.

Non viene disabilitata automaticamente la verifica TLS dopo un errore di
certificato. Configurare una catena CA attendibile e non considerare il flag
diagnostico una soluzione per Cloudflare.

| Fonte | Impiego |
| --- | --- |
| NBA CDN `static/json/staticData/playerIndex.json` | Indice ufficiale, con stagione verificata |
| NBA Stats `playerindex` | Fallback dell'indice corrente |
| NBA Content `public/1/leagues/nba/teams/<teamId>/roster` | Roster ufficiali e statistiche disponibili |
| NBA Stats `commonteamroster` | Ulteriore fallback ufficiale per squadra |
| NBA Stats `leaguedashplayerstats`, `leagueleaders` | Statistiche dei giocatori |
| NBA Stats `leaguestandings`, `playoffpicture` | Classifiche |
| NBA Stats `scheduleleaguev2` | Snapshot stagionale |
| NBA Stats info/game log/team stats | Arricchimenti di profili e statistiche |
| NBA CDN liveData | Scoreboard e boxscore |
| ESPN scoreboard | Calendario per intervallo e risultati |
| ESPN roster/schedule/summary | Arricchimenti e fallback dei dettagli |

Le richieste calendario ESPN coprono anche il giorno precedente e sono eseguite
con fino a quattro date in parallelo. Il mapping filtra le date italiane.
I payload upstream non sono tutti validati integralmente con Zod: i controlli
dei loader e dei mapper restano necessari.

## 9. Riferimento API

Il contratto completo, incluse query, limiti ed errori, e' in [api.md](./api.md).
Le risposte applicative usano `{ data, meta }`; `meta` puo' includere
`updatedAt`, `lastSuccessfulSync`, `stale`, `source`, `season` e `dataStatus`.
Health e seasons hanno forme specifiche.

`source` non e' un tracciamento esatto delle chiamate effettuate. Uno status 200
non garantisce freschezza: leggere `meta.stale` e i timestamp.
Home puo' rispondere parzialmente se alcuni dataset non arrivano entro il budget.

`POST /api/refresh` e' gia' presente: risponde 202 per accettazione, 200 se un
refresh e' in corso e 429 durante cooldown/quota. Non e' un controllo di salute
e l'accettazione non garantisce il completamento dei provider.

## 10. Modello dati

I [DTO backend](../backend/src/types/dto/) e i
[tipi frontend](../frontend/src/lib/types.ts) sono mantenuti separatamente.
Non esiste generazione automatica del client.

- `PlayerSummary` conserva ID NBA, identita', squadra, anagrafica e
  `averages: PlayerAverageLine | null`.
- Ogni metrica di `PlayerAverageLine`, comprese le presenze, puo' essere `null`.
- `statisticsStale` segnala medie precedenti riutilizzate durante un errore.
- I leader ammettono `gamesPlayed: null`.
- `GameSummary` distingue `scheduled`, `live`, `final` e punteggi mancanti.
- `GameDetail.dataAvailability` distingue dati disponibili, gara programmata
  e boxscore ancora in attesa.
- `PlayersResponse` espone `total`, `page`, `pageSize` e `items`.

Non estendere la nullabilita' di questi campi a tutti i numeri del progetto:
i game log e altri DTO hanno contratti propri. Zero e dato sconosciuto
non sono intercambiabili.

## 11. Servizi applicativi

### Home e Insights

Home carica dataset indipendenti e attende al massimo due secondi ciascuno,
consentendo una risposta parziale e il completamento in background.

Insights combina classifiche, statistiche squadra, giocatori e calendario.
Il fallback di attacco/difesa considera gare finali con score disponibili
negli ultimi sette giorni; le etichette dichiarano medie per partita
nell'intervallo, non nelle ultime sette gare.

### Giocatori e leader

L'appartenenza usa prima `playerIndex.json` del CDN NBA, accettato soltanto se
`parameters.Season` corrisponde alla stagione richiesta. In caso di errore o
stagione diversa tenta NBA Stats `playerindex`.
Il mapping richiede `ROSTER_STATUS=1` e squadra valida,
controlli di unicita' e copertura delle 30 squadre. Se l'indice non e'
utilizzabile, vengono caricati i 30 roster ufficiali, in gruppi di cinque.
Ogni squadra tenta prima NBA Content e poi `commonteamroster`. Il payload
Content viene validato con Zod; voci esplicitamente senza squadra vengono
escluse con log e squadre discordanti non vengono accettate.
Una risposta incompleta non deve sostituire il catalogo valido precedente.

Le statistiche vengono unite per ID NBA, con precedenza alle medie dashboard.
Le medie dell'indice sono considerate soltanto con `STATS_TIMEFRAME=Season`,
dopo dashboard e leader, senza ricavare presenze, minuti o percentuali assenti.
Anche i valori pubblicati in `stats.season` dei roster Content sono conservati,
comprese le presenze note; non vengono usati valori di carriera.
Non aggiungono tesserati al catalogo e non escludono chi non ha statistiche.
Se i provider statistici falliscono si possono conservare medie precedenti
con `statisticsStale`, anche completando singole metriche mancanti in una
risposta nuova ma parziale; altrimenti i dati mancanti restano `null`.

Il dettaglio arricchisce il giocatore gia' presente nel catalogo con informazioni
NBA, game log e fallback ESPN disponibili. ESPN non e' autorita' di appartenenza.
I leader sono derivati dalle metriche disponibili, non costituiscono un secondo
catalogo e non implementano tutte le soglie ufficiali di eleggibilita' NBA.

### Classifiche e squadre

Sono richieste 30 squadre univoche per accettare la classifica ufficiale.
Il fallimento dell'arricchimento di forma non elimina la classifica completa.
Il fallback da calendario deduplica le gare, esclude preseason/postseason
e richiede almeno 82 incontri regolari per ciascuna delle 30 squadre.
Prima del completamento delle assegnazioni NBA Cup puo' non essere disponibile.

La directory locale contiene identita', non record da usare come risultati.
Il dettaglio squadra combina gli arricchimenti disponibili; il suo TTL di profilo
puo' renderlo meno aggiornato delle classifiche a TTL breve.

### Calendario, partite e playoff

Il calendario unisce fonti in parallelo, con budget HTTP fino a due secondi
per fonte e prosecuzione dei caricamenti in background. I refresh forzati
non usano quel budget. Nessuna fonte disponibile significa errore, non un
calendario vuoto di successo. I filtri squadra/stato/fase sono applicati
dal servizio.

Il dettaglio partita mostra il boxscore quando disponibile e distingue
partite programmate da statistiche ancora mancanti. Il quadro playoff
combina classifiche e gare; accoppiamenti derivati e date codificate
non equivalgono a un calendario ufficiale aggiornato.

## 12. Frontend

React Router espone home, squadre/dettagli, giocatori/dettagli, classifiche,
playoff, calendario, partite/dettagli, leader e Insights.
`BrowserRouter` usa `import.meta.env.BASE_URL`.

TanStack Query usa `retry: 1`, `staleTime: 15000`, refresh al focus e
alla riconnessione, senza polling globale. Le pagine configurano intervalli
specifici: home 60 secondi, classifica 120 secondi, playoff 30 secondi.

Il client GET gestisce `{ error: string }` e risposte di errore non JSON;
un 503 ha un messaggio comprensibile. Le pagine distinguono un errore iniziale
da un refetch fallito: nel secondo caso i dati della query restano visibili.
La cache browser e' distinta da quella server e non viene persistita su disco.

Players offre pulsanti Precedente/Successiva e indicazione pagina/totale.
Ricerca e filtri sono nell'URL; cambiarli azzera la pagina. La UI non applica
un ulteriore filtro su statistiche, presenze o disponibilita' fisica.

Il calendario visualizza un giorno `Europe/Rome`: `date`, altrimenti `from`,
altrimenti oggi. La richiesta imposta `from=to`; non e' una vista multigiorno.
Le schede usano colonne automatiche in base allo spazio e matchup a tutta
larghezza, senza comprimere loghi, codici squadra e score.

`formatGameScore` rende `--` per gare programmate o score mancanti e conserva
gli zeri reali. `formatNumber` rende `--` per valori mancanti.
Le immagini NBA mancanti hanno un placeholder e non nascondono i giocatori.

## 13. Build e distribuzione

Il backend compila con `tsc -p tsconfig.json` in `backend/dist`, con moduli
NodeNext e import interni `.js`. La pubblicazione usa Wrangler e l'entry
`src/index.ts`, non `node dist/server.js`.

Il frontend esegue i typecheck app/configurazione e Vite, con output
`frontend/dist`. `vite preview` serve a verificare il bundle, non a pubblicarlo.

Il workflow [deploy.yml](../.github/workflows/deploy.yml) pubblica soltanto
il frontend al push su `main`, imposta `VITE_BASE_PATH=/NBA-API/` e usa il
secret `VITE_API_BASE_URL` per l'URL Worker. Copia `index.html` in `404.html`
per l'apertura diretta delle rotte React su GitHub Pages.

Ordine per modifiche a entrambi: controlli, deploy Worker, verifica API
pubbliche, commit/push su `main`, attesa GitHub Action e verifica del sito.
Non ricreare KV o cambiare il secret se binding e URL restano gli stessi.
Procedura completa in [DEPLOY.md](../DEPLOY.md).

## 14. Test e controlli

L'ultima esecuzione sul codice applicativo del 30 novembre 2026 ha superato:

| Controllo | Risultato |
| --- | --- |
| Vitest backend | 85 test |
| Vitest frontend | 14 test |
| TypeScript backend/frontend | Superato |
| Build backend/frontend | Superata |
| `git diff --check` | Superato |

Le suite coprono cache/KV, client e retry, rotte indisponibili, classifiche,
roster, calendario, risultati, sincronizzazione pianificata, servizi,
messaggi HTTP frontend, conservazione dei dati dopo refetch fallito,
paginazione e presentazione dei punteggi.

```powershell
npm run test
npm run typecheck
npm run build
```

Esempi mirati:

```powershell
npm run test --workspace backend -- src/modules/shared/players.test.ts src/modules/shared/calendar.test.ts src/modules/shared/standings.test.ts
npm run test --workspace frontend -- src/test/Pages.test.tsx src/test/api.test.ts src/test/HomePage.test.tsx
```

Verifiche browser eseguite: calendario a 13 larghezze fra 320 e 1920 px,
gare finali/programmate ed etichette lunghe senza sovrapposizioni; 527 giocatori
raggiungibili in 11 pagine; rendering di squadre, classifica, leader e Insights.
Il confronto live con i 30 roster NBA e' riportato in [Fonti dati](./data-sources.md).
Sono verifiche di questa revisione, non una suite E2E automatica permanente.
Il backend ripubblicato e' stato verificato anche da Cloudflare: tutte le
11 pagine Players hanno risposto 200, con 527 appartenenze esatte, 480 giocatori
con statistiche e 47 senza. NBA Content ha consentito il caricamento nonostante
i timeout Stats e i 403 CDN; gli altri dataset possono ancora utilizzare
snapshot stale se i rispettivi provider non sono disponibili.

## 15. Diagnosi e manutenzione

| Sintomo | Verifica |
| --- | --- |
| Worker sano ma dati indisponibili | Endpoint dati, provider e log; health non prova tutta la rete |
| Players sembra incompleto | `data.total`, filtri, pagina e appartenenze ufficiali |
| HTTP 503 dopo deploy | Provider dal Worker e disponibilita' dello snapshot della nuova chiave |
| Dati precedenti ancora visibili | `meta.stale`, TTL e stato del refresh; non e' necessariamente un errore UI |
| Statistiche `--` | Campo `null` o medie assenti; non impostare zero |
| Errore foto | URL/CDN e placeholder, senza rimuovere il giocatore |
| Pagina interna non si apre su Pages | Base `/NBA-API/`, workflow e fallback `404.html` |
| Errori TLS locali | Catena CA/proxy; mantenere la verifica TLS attiva |

Il nuovo catalogo usa `players-catalog:v3-official-rosters:<stagione>`:
non carica i vecchi elenchi parziali. Dopo deploy puo' quindi partire a freddo.
Se i provider sono bloccati da Cloudflare, fermare la procedura prima del
push frontend e investigare i log, senza ripristinare dati incompleti.

Riavviare Wrangler svuota L1, non KV. Non eliminare la cache di produzione
come passaggio ordinario di deploy. I log sono su console con prefissi
dei moduli; non costituiscono una piattaforma di tracing o allarme dedicata.

## 16. Sicurezza e limiti

Il progetto usa fonti pubbliche senza SLA e non implementa autenticazione
applicativa. CORS limita le origini browser, ma non sostituisce autorizzazione.
Il refresh manuale ha limiti propri, non un rate limiting generale delle API.
Non committare token Cloudflare, segreti o file di ambiente.

Stato stale non significa aggiornamento in tempo reale. Conteggi dei roster,
statistiche e dettagli dipendono da fonti e cache; immagini e campi anagrafici
possono mancare. Le soglie delle fasi e alcune date postseason restano euristiche.
Il calendario completo richiesto dal fallback classifiche puo' non essere
disponibile prima dell'assegnazione di tutte le gare NBA Cup.

Non dichiarare un deploy verificato soltanto perche' test e build locali
sono passati: verificare separatamente i dati dall'ambiente Cloudflare.

## 17. Manutenzione dei contratti

Quando cambiano DTO, allineare i tipi frontend e il riferimento API.
Mantenere distinti appartenenza al roster, statistiche e stato di disponibilita'.
Riutilizzare client, cache, loader e formattatori condivisi, senza introdurre
richieste duplicate o fallback con dati inventati.

Le modifiche a fonti, validatori o finestre temporali richiedono test mirati
per cache vuota, dati stale, refresh fallito e confini di data rilevanti.
Un confronto dei roster deve verificare ID e squadra, non soltanto un totale
piu' alto. Aggiornare chiavi cache quando il vecchio contenuto non e' compatibile.

## 18. Riferimenti e glossario

- [README](../README.md): avvio e panoramica.
- [Deploy](../DEPLOY.md): procedura operativa e controlli pubblici.
- [Architettura](./architecture.md): componenti e flusso dati.
- [API](./api.md): endpoint, parametri, envelope ed errori.
- [Fonti dati](./data-sources.md): sorgenti e snapshot roster verificato.

| Termine | Significato |
| --- | --- |
| DTO | Contratto tipizzato scambiato fra API e frontend |
| Envelope | Contenitore `{ data, meta }` |
| TTL | Durata di freschezza; distinta dalla retention KV |
| Stale | Dato precedente o risposta degradata, esplicitamente segnalata |
| Stale-while-revalidate | Uso immediato del dato precedente con refresh in background |
| L1 / L2 | Memoria dell'istanza / cache KV condivisa |
| Snapshot | Dati acquisiti in un momento preciso, non garanzia di freschezza futura |
| Fallback | Fonte o percorso alternativo validato, non dati inventati |
| Upstream | Provider esterno interrogato dal backend |
