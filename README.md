# NBA Dashboard

Monorepo per una web app NBA composta da backend Hono su Cloudflare Workers e frontend React/Vite su GitHub Pages. Il backend aggrega le fonti pubbliche gratuite NBA ed ESPN; in sviluppo i due workspace vengono eseguiti localmente.

## Requisiti

- Node.js 22.12+ (richiesto anche da Wrangler)
- npm 10+
- accesso locale alla rete del PC per le chiamate a endpoint ESPN e NBA pubblici

## Installazione

```bash
npm install
```

## Avvio completo

```bash
npm run dev
```

L’avvio avvia in parallelo:

- Frontend: http://127.0.0.1:5173
- Backend: http://127.0.0.1:4001 (Wrangler)

Lo script root usa `concurrently` con chiusura automatica dei worker se uno dei due processi fallisce.

## Struttura del progetto

- `backend/`: API Hono/Workers, cache, client NBA, servizi e validazione
- `frontend/`: app React, pagine, componenti, query TanStack, stile locale
- `docs/`: documentazione architetturale e fonti dati

## Rilevamento automatico della stagione

La stagione non è fissa nel codice. Il backend determina la stagione in modo centralizzato in `backend/src/config/season.ts`:

1. `getCurrentSeason()` infiere la stagione dalla data UTC, con cambio ad ottobre;
2. `validateSeason` verifica formato `YYYY-YY` e consecutivita' degli anni;
3. `getSeasonPhase` distingue `preseason`, `regular-season`, `nba-cup`, `play-in`, `playoffs` e `offseason` mediante soglie temporali.

Il binding `NBA_SEASON` viene letto dalla configurazione runtime, ma non sostituisce
le chiamate a `getCurrentSeason()` nei servizi e nel client. Non va quindi usato
come selettore storico end-to-end. Le soglie delle fasi non sono date ufficiali NBA.

## Stagione

Il frontend usa esclusivamente la stagione determinata dal backend; non è disponibile una selezione manuale di stagioni storiche.

La home aggiorna automaticamente la panoramica ogni 60 secondi; non contiene un
pulsante di aggiornamento manuale. La classifica viene mostrata indipendentemente
dal caricamento della panoramica; le partite di oggi seguono il giorno italiano.
Anche l'API home attende al massimo 2 secondi ciascun dataset: i dati mancanti
sono segnalati tramite metadati stale e vengono recuperati in background.

## Fonti dati

Il backend usa endpoint pubblici NBA già esistenti e li gestisce attraverso il client dedicato. Le chiamate sono centralizzate in `backend/src/nba-client/`: ESPN fornisce calendario e fallback dei dettagli, NBA CDN scoreboard/boxscore e NBA Stats statistiche/classifiche. Le risposte vuote o non valide non sostituiscono snapshot validi.

L'elenco Players usa l'indice ufficiale NBA sul CDN (`playerIndex.json`),
verificando la stagione del payload, `ROSTER_STATUS=1` e una squadra NBA valida,
senza filtri su infortuni, disponibilita' o presenze. NBA Stats `playerindex`
rimane un fallback se il CDN non risponde o contiene una stagione diversa.
Se l'indice manca o non copre tutte le 30 squadre, vengono richiesti i 30 roster
ufficiali dell'API pubblica NBA Content, con `commonteamroster` come ulteriore
fallback per squadra. Le appartenenze esplicitamente prive di squadra vengono
escluse; ID duplicati e squadre discordanti non vengono accettati.
Le statistiche arricchiscono il catalogo per ID NBA,
ma non ne decidono l'appartenenza: valori mancanti restano `null` e statistiche
precedenti ancora disponibili vengono mantenute come stale durante un errore.
Anche punti, rimbalzi e assist stagionali dell'indice possono integrare le
statistiche: dati di carriera non vengono usati come medie della stagione.
Le metriche non disponibili restano `null`; quelle precedenti ancora presenti
in cache vengono conservate come stale se i provider statistici falliscono.
I roster NBA Content forniscono anche le statistiche stagionali effettivamente
disponibili, comprese le presenze; le metriche non pubblicate restano `null`.
ESPN non decide l'appartenenza ai roster, perche' puo' conservare giocatori
svincolati. Roster ufficiali vuoti, mancanti o con identita' duplicate non
sostituiscono un catalogo completo in cache. Le richieste ai 30 roster sono solo
un fallback, con cache in memoria senza operazioni KV aggiuntive.
Il frontend permette di sfogliare tutte le pagine del catalogo.
Le metriche Insights di fallback sono medie per partita negli ultimi sette giorni,
non necessariamente nelle ultime sette partite.

La verifica del 30 novembre 2026 ha confrontato ogni ID e squadra con i roster
ufficiali delle 30 franchigie: **527 giocatori**, di cui **480 con statistiche**
e **47 senza statistiche**. Il totale e' uno snapshot, non un valore fisso o un
criterio di validazione. Quattro appartenenze presenti soltanto su ESPN sono state
escluse. Dettagli e conteggi per squadra in [Fonti dati](./docs/data-sources.md).

Il calendario mostra un giorno italiano alla volta (`Europe/Rome`) e adatta
il numero di schede allo spazio disponibile, mantenendo leggibili orari, squadre,
risultati ed etichette anche su mobile. `formatGameScore` mostra `--` per le
partite programmate e conserva gli zeri reali nelle gare iniziate o concluse.

## Cache locale

La cache L1 in memoria è gestita da `backend/src/cache/memoryCache.ts`; in Cloudflare Workers la cache L2 condivisa usa il binding KV `NBA_CACHE`:

- chiavi per dataset e stagione;
- TTL differenziati;
- refresh in background;
- dato stale mantenuto fino al refresh;
- deduplicazione delle richieste concorrenti;
- cache delle partite recenti e dei singoli roster solo in memoria, senza letture
  o scritture KV; a mezzanotte italiana le partite recenti vengono rivalidate e
  i dati stale vengono filtrati sul nuovo intervallo;
- cache L1 riutilizzata tra richieste nello stesso Worker e refresh mantenuti
  attivi tramite `waitUntil`;
- statistiche di health check via `/api/health`.

## Gestione errori

Il backend:

- valida input, query param e payload esterni;
- espone errori leggibili senza stack trace nel JSON;
- restituisce HTTP 503 con `{ error: string }` quando non esistono dati disponibili,
  senza creare classifiche, roster o risultati fittizi;
- segnala metadati `stale` quando serve l’ultimo dato valido disponibile.

Un errore durante il ricaricamento non nasconde i dati gia' disponibili nel client.
Una classifica ufficiale completa rimane valida anche senza le statistiche di
forma opzionali. La ricostruzione dai risultati richiede un calendario completo
(almeno 82 partite per ciascuna delle 30 squadre), esclude preseason e postseason
e non usa intervalli recenti come se fossero l'intera stagione. Prima che siano
assegnate tutte le partite della NBA Cup, questo fallback puo' non essere
disponibile: si usano la classifica ufficiale o lo snapshot precedente, non totali
parziali.

## Comandi disponibili

```bash
npm run dev
npm run build
npm run typecheck
npm run test
npm run test --workspace backend
npm run test --workspace frontend
```

## Deploy del backend

Il backend usa Wrangler e legge la configurazione dai binding definiti in
`backend/wrangler.toml`. Per lo sviluppo locale:

```bash
npm run dev --workspace backend
```

Per pubblicare il Worker:

```bash
npm run deploy --workspace backend
```

Il repository contiene gia' i binding KV configurati: per aggiornare il Worker
esistente non ricreare i namespace e non sostituire i relativi ID.
Solo per una nuova installazione su un altro account, creare namespace propri
e configurare i binding corrispondenti:

```bash
npx wrangler kv namespace create NBA_CACHE
npx wrangler kv namespace create NBA_CACHE --preview
npx wrangler deploy --config backend/wrangler.toml
```

Non sono richieste API key per ESPN o per le fonti NBA pubbliche. Per il deploy del
frontend, configura però il secret GitHub Actions `VITE_API_BASE_URL` con l’URL
pubblico completo del Worker, incluso `https://` (per esempio
`https://<worker>.<account>.workers.dev`). Il valore deve essere l’URL realmente
stampato da `wrangler deploy`, non un hostname inventato o un percorso GitHub Pages.
I Cron Trigger configurati aggiornano scoreboard/live ogni 2 minuti, calendario
ogni 6 ore e dataset stagionali ogni giorno; il Worker esegue ogni refresh in modo
indipendente.

Il calendario carica le fonti in parallelo. Nelle richieste HTTP ogni fonte ha un
budget di 2 secondi: se una fonte non arriva in tempo, i dati delle altre fonti
disponibili sono mostrati come non aggiornati e il caricamento continua in
background. Se nessuna fonte calendario risponde, viene segnalato un errore.
I refresh pianificati non usano questo limite.

## Test e build

Il progetto include test con Vitest per backend e frontend. Il comando root esegue entrambe le suite e controlla le fondamenta di stagione e cache.

L'ultima verifica del codice, il 30 novembre 2026, ha eseguito con successo
**85 test backend**, **14 test frontend**, entrambi i typecheck e le due build.
Sono coperti anche errori 503, dati in cache dopo un refetch fallito, roster
indipendenti dalle statistiche, classifiche parziali e intervalli di sette giorni.
Questi risultati non sostituiscono la verifica delle API dal Worker dopo il deploy.
La verifica successiva del backend pubblicato ha attraversato tutte le 11 pagine:
527 ID univoci associati correttamente alle 30 squadre, 480 giocatori con
statistiche e 47 senza, senza usare risposte HTTP precedenti in cache.
Dal Worker NBA Stats ha prodotto timeout e il CDN NBA risposte 403:
il catalogo viene comunque caricato dai roster ufficiali NBA Content.

Per la procedura completa prima del push e del deploy consultare
[DEPLOY.md](./DEPLOY.md).

Prima di pubblicare il frontend, eseguire la stessa build usata da GitHub Pages:

```bash
npm run build --workspace frontend
npm run preview --workspace frontend
```

Con il preview standard aperto, verificare anche un refresh diretto su `/standings`,
`/players` e su una pagina dettaglio. In produzione i percorsi includono il prefisso
`/NBA-API/`, impostato dal workflow tramite `VITE_BASE_PATH`. Il workflow pubblica una copia di
`index.html` come `404.html`, necessaria perché GitHub Pages possa avviare React
anche quando si apre direttamente una rotta interna.

## Risoluzione problemi

- Backend non raggiungibile: verificare che l’app sia stata avviata con `npm run dev`.
- Frontend non raggiungibile: controllare la porta 5173 e la presenza del proxy `/api` in Vite.
- HTTP 503: verificare i log del Worker e la raggiungibilita' dei provider.
  Senza snapshot valido non vengono restituiti cataloghi o classifiche sintetici.
- Meno giocatori del previsto: controllare `data.total`, filtri e paginazione;
  la dimensione di una pagina non e' il totale del roster NBA.
- TLS: per problemi locali con certificati, usare `NBA_ALLOW_INSECURE_TLS=1` solo come workaround temporaneo.

## Pulizia cache locale

La cache locale è in memoria e viene svuotata con il restart del backend. In produzione
KV è condivisa tra le istanze; per azzerarla usare la dashboard Cloudflare o Wrangler.

```bash
npm run dev
```

## Limiti noti

- il backend usa dati pubblici NBA senza autenticazione e senza garantire SLA;
- le emittenti mostrate nel calendario sono solo quelle comunicate dalla fonte NBA;
  se il payload non le contiene viene mostrato esplicitamente che il dato non è disponibile;
- alcune sezioni storiche o in tempo reale possono essere incomplete se la fonte non restituisce i campi richiesti;
- il frontend mostra correttamente i dati realmente disponibili, senza inventare statistiche mancanti.

## Documentazione

- [Deploy e controlli prima del push](./DEPLOY.md)
- [Architettura](./docs/architecture.md)
- [Contratto API](./docs/api.md)
- [Fonti dati e verifica dei roster](./docs/data-sources.md)
- [Documentazione tecnica](./docs/documentazione-tecnica.md)
