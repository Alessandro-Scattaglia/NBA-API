# Architettura

## Workspace e distribuzione

Il progetto e' un monorepo npm:

- backend: Hono, TypeScript e Zod su Cloudflare Workers;
- frontend: React, Vite, TanStack Query e React Router su GitHub Pages.

`npm run dev` avvia i due workspace tramite `concurrently`. In sviluppo Vite
inoltra `/api` a Wrangler su `http://127.0.0.1:4001`. In produzione il frontend
usa `VITE_API_BASE_URL`; il router usa la base `/NBA-API/` impostata dal workflow.

## Backend

- [`index.ts`](../backend/src/index.ts): entry point Worker, handler HTTP e Cron.
- [`app.ts`](../backend/src/app.ts): applicazione Hono, CORS e gestione errori.
  Le origini consentite comprendono `FRONTEND_ORIGIN` e i due host locali Vite.
- [`routes/api.ts`](../backend/src/routes/api.ts): rotte HTTP e validazione query.
- [`modules/services.ts`](../backend/src/modules/services.ts): composizione dei
  servizi con client e cache iniettabili.
- [`modules/shared/datasets.ts`](../backend/src/modules/shared/datasets.ts):
  caricamento, mapping e validazione dei dataset condivisi.
- [`modules/shared/rosters.ts`](../backend/src/modules/shared/rosters.ts):
  fallback ai 30 roster ufficiali NBA Content, poi NBA Stats, e roster ESPN
  per arricchimenti anagrafici.
- [`nba-client/client.ts`](../backend/src/nba-client/client.ts): trasporto verso
  NBA Stats, NBA CDN ed ESPN, timeout e retry selettivi.
- [`cache/memoryCache.ts`](../backend/src/cache/memoryCache.ts): cache L1,
  lettura L2 KV, stale-while-revalidate e deduplicazione dei caricamenti.
- [`scheduled.ts`](../backend/src/scheduled.ts): aggiornamenti pianificati.

L'applicazione riutilizza servizi e cache per i binding del Worker.
`executionCtx.waitUntil` mantiene attivi i refresh di cache dopo la risposta.
Non esiste un server Express o un bootstrap `server.ts`.

## Flusso dati e affidabilita'

1. Il frontend richiede `/api/...` tramite proxy locale o URL del Worker.
2. Hono valida i parametri e invoca il servizio.
3. Il servizio consulta cache e provider, valida i dati necessari e produce DTO.
4. Uno snapshot valido viene mantenuto se il refresh fallisce; i metadati
   segnalano lo stato stale.
5. Se manca un dataset utilizzabile, le rotte con gestione esplicita
   dell'indisponibilita' rispondono 503 con `{ error: string }`, non con dati fittizi.
6. Il frontend mostra l'errore senza nascondere i dati gia' presenti nella query.

Il catalogo Players si basa sull'appartenenza ai roster NBA, non sulla presenza
nelle statistiche. L'indice ufficiale arriva prima dal CDN NBA, con controllo
della stagione; NBA Stats rimane un fallback. Le medie stagionali presenti
nell'indice possono integrare le metriche disponibili, preservando come stale
quelle precedenti in caso di guasto statistico.
Se l'indice non e' utilizzabile, i 30 roster NBA Content forniscono appartenenze
e statistiche disponibili senza dipendere da Stats o CDN. Le voci esplicitamente
senza squadra vengono escluse; i roster discordanti tentano la fonte Stats,
senza accettare identita' o appartenenze ipotizzate.
Il fallback delle classifiche richiede un calendario completo,
non un campione di gare recenti. Dettagli in [Fonti dati](./data-sources.md).

## Cache e aggiornamenti

L1 e' locale all'istanza; L2 usa il binding `NBA_CACHE`. Le richieste HTTP normali
non abilitano le scritture KV dei dataset; i servizi dei Cron le abilitano e
confrontano i contenuti per evitare scritture identiche.

I singoli roster e le partite recenti usano solo L1. Per questi caricamenti
`persist=false` evita sia letture sia scritture KV.

I Cron gia' configurati controllano scoreboard/risultati ogni 2 minuti,
calendario ogni 6 ore e dataset stagionali ogni giorno. Le richieste HTTP
del calendario applicano un budget per fonte; i refresh forzati pianificati
non usano quel limite applicativo.

## Frontend

- [`App.tsx`](../frontend/src/app/App.tsx): router e impostazioni TanStack Query.
- [`api.ts`](../frontend/src/lib/api.ts): client HTTP e messaggi per errori JSON
  e risposte GET 503 non JSON.
- [`types.ts`](../frontend/src/lib/types.ts): contratti da mantenere allineati ai DTO backend.
- [`format.ts`](../frontend/src/lib/format.ts): formattazione condivisa, inclusi
  punteggi programmati `--`, zeri reali e valori statistici mancanti.
- [`PlayersPage`](../frontend/src/pages/PlayersPage/PlayersPage.tsx):
  ricerca, filtri e paginazione navigabile senza filtri impliciti su presenze
  o disponibilita' fisica.
- [`CalendarPage`](../frontend/src/pages/CalendarPage/CalendarPage.tsx):
  giorno italiano, filtri e schede responsive senza colonne interne compresse.

La cache TanStack Query e' distinta da L1/KV. Non esiste un polling globale:
home, classifiche e playoff configurano intervalli propri. La stagione e'
determinata dal backend, senza selettore storico nella UI.

## Pubblicazione

Il backend viene pubblicato manualmente con `npm run deploy --workspace backend`.
Il push su `main` attiva il workflow GitHub Pages per il solo frontend.
Per modifiche a entrambi, pubblicare e verificare prima il Worker.

Riferimenti: [API](./api.md), [documentazione tecnica](./documentazione-tecnica.md)
e [procedura deploy](../DEPLOY.md).
