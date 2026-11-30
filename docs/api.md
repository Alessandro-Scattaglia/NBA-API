# API

Il backend Hono espone le rotte sotto `/api`, localmente tramite Wrangler e
in produzione tramite Cloudflare Workers. Il riferimento implementativo e'
[`routes/api.ts`](../backend/src/routes/api.ts).

## Endpoint

| Metodo | Percorso | Contenuto |
| --- | --- | --- |
| GET | `/api/health` | Stato Worker, stagione, cache e stato osservato dei provider |
| GET | `/api/seasons` | Stagione corrente e lista supportata, limitata alla corrente |
| GET | `/api/seasons/current` | Stagione corrente |
| GET | `/api/home` | Partite, leader e panoramica; puo' essere parziale |
| GET | `/api/insights` | Forma, attacco, difesa, giocatori e partite di interesse |
| GET | `/api/teams` | Squadre per conference con dati di classifica |
| GET | `/api/teams/:teamId` | Dettaglio squadra, roster, statistiche e gare recenti |
| GET | `/api/players` | Roster NBA attuali, filtrati e paginati |
| GET | `/api/players/:playerId` | Profilo e statistiche disponibili del giocatore |
| GET | `/api/standings` | Classifiche East/West e note play-in |
| GET | `/api/playoffs` | Quadro postseason, serie, partite e date chiave |
| GET | `/api/calendar` | Partite nell'intervallo e filtri richiesti |
| GET | `/api/games/:gameId` | Dettaglio partita e boxscore quando disponibile |
| GET | `/api/leaders` | Graduatorie delle categorie statistiche |
| POST | `/api/refresh` | Richiesta di aggiornamento dei dataset in background |

`/api/health` non avvia una verifica di rete completa: un Worker sano puo'
comunque avere uno o piu' provider indisponibili. Il campo `seasonPhase` diretto
di health e `data.phase` delle rotte seasons restano `regular-season`;
`meta.seasonPhase` delle rotte seasons usa invece il calcolo temporale.

## Parametri e paginazione

| Endpoint | Parametri |
| --- | --- |
| `/api/players` | `search`, `teamId`, `position`, `page`, `pageSize` |
| `/api/calendar` | `from`, `to`, `teamId`, `status`, `phase` |
| `/api/leaders` | `limit` |

- Gli ID numerici validati devono essere interi positivi.
- `page` parte da 1; `pageSize` ha default 30 e massimo 50.
- `search` confronta nome giocatore e squadra senza distinguere maiuscole;
  `position` cerca una sottostringa della posizione.
- `limit` dei leader ha default 10 e massimo 20.
- `status`: `scheduled`, `live`, `final`.
- `phase`: `preseason`, `regular-season`, `play-in`, `playoffs`, `other`.
- Le date sono attese come `YYYY-MM-DD`; lo schema HTTP controlla che siano
  stringhe, non effettua una validazione semantica completa.

Esempio:

```http
GET /api/players?page=1&pageSize=50
```

`data.total` conta tutti i giocatori dopo i filtri; `data.items` contiene soltanto
la pagina richiesta. Il numero di pagine e' `Math.ceil(total / pageSize)`.
Una pagina oltre il totale restituisce `items: []`: non indica un guasto provider.
Non vengono esclusi giocatori infortunati, inattivi o senza statistiche.

Il parametro `season` e' validato sulle liste teams, players, standings, playoffs,
calendar e leaders, ma non seleziona un dataset storico. I servizi usano la
stagione corrente. Un valore formalmente valido non garantisce dati di quell'anno.

## Risposte e metadati

Le risposte applicative usano un envelope:

```json
{
  "data": {},
  "meta": {
    "updatedAt": "2026-11-30T21:00:00.000Z",
    "lastSuccessfulSync": "2026-11-30T21:00:00.000Z",
    "stale": false,
    "source": ["cdn.nba.com/static/json/staticData/playerIndex.json"],
    "dataStatus": "updated"
  }
}
```

L'esempio illustra il contenitore, non un payload completo. I campi opzionali
dipendono dal servizio; `lastSuccessfulSync` puo' essere omesso per dati stale.
`source` descrive le fonti del servizio, non una traccia esatta di ogni richiesta.
`updatedAt` e' il timestamp del dataset, non necessariamente dell'evento sportivo.

Eccezioni: health restituisce un oggetto diretto; le rotte seasons usano
`meta.season`, `meta.seasonPhase`, `meta.source`, `meta.fetchedAt` e `meta.stale`.
Non assumere che ogni risposta contenga tutti questi campi.

### Dati mancanti

- `PlayerSummary.averages` puo' essere `null`; anche i singoli campi delle medie
  possono essere `null`.
- `statisticsStale: true` segnala medie precedenti riutilizzate dopo un errore
  dei provider statistici; viene propagato anche `meta.stale`.
- Le medie possono essere parziali: l'indice CDN puo' fornire punti, rimbalzi e
  assist stagionali anche quando dashboard e altre statistiche non sono
  raggiungibili. Presenze, minuti o percentuali sconosciuti rimangono `null`;
  eventuali metriche precedenti vengono preservate come stale.
- Se l'indice non e' disponibile, i roster ufficiali NBA Content forniscono
  appartenenze e metriche stagionali pubblicate, incluse presenze quando note.
  Non vengono inclusi giocatori esplicitamente senza squadra nel payload.
- Le presenze nelle voci leader possono essere `null`, non uno zero inventato.
- `null` non significa zero: i client devono conservare la distinzione.
- Una gara programmata non ha un punteggio da presentare: la UI mostra `--`.
  Uno score reale pari a zero rimane invece visibile.

## Errori e dati stale

Le rotte teams, dettaglio squadra, players, standings, playoffs, calendar e
leaders restituiscono **HTTP 503** quando il caricamento fallisce e non esiste
un dataset utilizzabile. Gli errori client gia' classificati come 4xx vengono
propagati. Esempio:

```json
{ "error": "Player data is temporarily unavailable." }
```

Non vengono restituite classifiche inventate, roster incompleti o liste vuote
di successo per mascherare questi errori. Un refresh fallito non sostituisce
uno snapshot valido: la cache puo' rispondere **200 con `meta.stale: true`**.
Le liste legittimamente vuote, per esempio dopo un filtro, rimangono valide.

Home puo' rispondere parzialmente usando i dataset disponibili. Insights,
dettaglio giocatore e dettaglio partita propagano gli errori non gestiti al
gestore Hono, quindi non e' garantito che ogni indisponibilita' sia un 503.

Gli schemi di ID e filtri producono 400; gli errori di validazione della stagione
non hanno ancora uno status uniforme e possono diventare 503 nelle rotte che
catturano l'indisponibilita'. Una rotta inesistente restituisce 404.
Il gestore generale risponde con `{ error, status }`, senza stack trace.

Il client frontend GET accetta sia `{ error: string }` sia errori non JSON,
mostrando un messaggio di indisponibilita' per i 503. Le pagine mantengono
i dati della query precedente quando il refetch della stessa query fallisce.

## Refresh manuale esistente

`POST /api/refresh` non richiede un body:

- 202: `data.status = "accepted"`, elaborazione in background;
- 200: `data.status = "running"`, aggiornamento gia' in corso;
- 429: `data.status = "cooldown"` con `data.remainingSeconds`.

Il servizio prevede un cooldown locale di 15 minuti e una quota di quattro
accettazioni in 24 ore, con supporto KV per la quota condivisa. La risposta
202 non certifica che i provider abbiano completato l'aggiornamento.
Non usare questo endpoint come polling o come controllo ordinario del deploy.

## Controlli PowerShell

```powershell
Invoke-RestMethod 'http://127.0.0.1:4001/api/health'
Invoke-RestMethod 'http://127.0.0.1:4001/api/players?page=1&pageSize=50'
Invoke-RestMethod 'http://127.0.0.1:4001/api/standings'
Invoke-RestMethod 'http://127.0.0.1:4001/api/insights'
```

Usare gli ID ricevuti dalle liste per i dettagli; mantenere gli zeri iniziali
degli ID partita, che sono stringhe.

Approfondimenti: [fonti](./data-sources.md), [architettura](./architecture.md),
[documentazione tecnica](./documentazione-tecnica.md), [deploy](../DEPLOY.md).
