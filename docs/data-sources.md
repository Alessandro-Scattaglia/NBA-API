# Fonti dati NBA

## Panoramica

Il backend usa esclusivamente endpoint pubblici gratuiti NBA ed ESPN, senza
API key o servizi a pagamento. Le richieste passano dal
[client server-side](../backend/src/nba-client/client.ts); i provider possono
applicare timeout, blocchi di rete o modificare i payload senza preavviso.
La disponibilita' verificata in locale non garantisce quella da Cloudflare.

## Squadre e classifiche

- Identita' delle 30 franchigie: directory locale con ID NBA, codici e conference.
  Non viene usata per inventare record sportivi.
- Classifiche: NBA Stats `leaguestandings` e `playoffpicture`.
- Una classifica accettata deve contenere tutte le 30 squadre senza duplicati.
- L'arricchimento di ultime dieci gare e streak e' opzionale: un suo errore
  non elimina una classifica ufficiale completa.
- Il fallback dal calendario deduplica le gare, esclude preseason/postseason
  e richiede tutte le squadre con almeno 82 incontri di regular season ciascuna.
  Un intervallo recente non e' una classifica stagionale completa.
- Prima dell'assegnazione di tutte le partite NBA Cup il fallback puo' non essere
  disponibile: si mantiene lo snapshot precedente o si segnala indisponibilita'.

## Giocatori: appartenenza e statistiche separate

Il catalogo usa ID NBA e l'appartenenza corrente, indipendentemente da infortuni,
stato Out, inattivita', disponibilita' temporanea o numero di presenze.

1. **Fonte primaria:** indice ufficiale
   `https://cdn.nba.com/static/json/staticData/playerIndex.json`, con verifica
   di `parameters.Season`, `ROSTER_STATUS=1` e squadra NBA valida. NBA Stats
   `playerindex` rimane un fallback se il CDN fallisce o ha una stagione diversa.
   Vengono controllate copertura delle 30 squadre, identita' mappate e unicita'
   degli ID. Il CDN evita la dipendenza primaria da NBA Stats, che nella
   verifica dal Worker ha prodotto timeout per indice e dashboard.
2. **Fallback:** tutti i 30 roster di
   `https://content-api-prod.nba.com/public/1/leagues/nba/teams/<teamId>/roster`.
   ID, nome e squadra vengono validati; voci esplicitamente senza squadra
   vengono escluse con log. Per una risposta mancante, vuota o non valida si
   tenta `commonteamroster` di NBA Stats, result set `CommonTeamRoster`.
   Appartenenze duplicate o roster mancanti non producono un catalogo parziale.
   Le richieste avvengono in gruppi di cinque e i singoli roster usano solo L1.
3. **Statistiche:** `leaguedashplayerstats` e, in alternativa per i valori
   disponibili, `leagueleaders`, uniti per ID NBA. Le statistiche per partita
   del dashboard hanno precedenza. Punti, rimbalzi e assist dell'indice sono
   usati solo con `STATS_TIMEFRAME=Season` e almeno una metrica disponibile,
   dopo dashboard e leader. Non aggiungono giocatori al roster e non
   trasformano statistiche di carriera in medie stagionali.
   Sono conservate anche le metriche pubblicate in `stats.season` dei roster
   NBA Content: presenze, punti, rimbalzi, assist e rubate, quando disponibili.
4. **Dati mancanti:** medie assenti e metriche sconosciute restano `null`;
   gli zeri effettivamente ricevuti restano zero. In caso di errore statistico
   vengono conservate medie precedenti disponibili, anche per singole metriche
   mancanti da una nuova risposta parziale, con `statisticsStale`.

`leagueleaders` non e' un elenco completo di tesserati. Il vecchio fallback
basato sulle statistiche poteva percio' ridurre il catalogo a 283 giocatori.
La paginazione non deve essere confusa con il totale: la UI permette ora di
raggiungere tutte le pagine, senza filtri impliciti sulla disponibilita'.

I roster ESPN vengono validati e memorizzati in memoria per gli arricchimenti
anagrafici dei dettagli, ma **non decidono l'appartenenza al catalogo**:
possono conservare giocatori svincolati. Nei dettagli esistono anche fallback
ESPN per calendario e statistiche delle singole gare; non modificano il roster.

### Verifica del 30 novembre 2026

Confronto per ID e squadra fra catalogo e roster ufficiali di tutte le 30 squadre:

- 527 giocatori univoci e appartenenze confermate;
- 480 con statistiche e 47 senza statistiche;
- tutti i precedenti 283 conservati, 244 giocatori aggiunti;
- nessun roster mancante nel confronto e nessuna identita' di appartenenza
  non verificata nel catalogo finale;
- manca il peso di Jaylen Wells (MEM) e Tolu Smith (DET), non la loro identita'
  o appartenenza;
- 527 collegamenti distinti raggiunti su 11 pagine da 50 elementi al massimo.

| Squadra | Totale | Senza statistiche | Squadra | Totale | Senza statistiche |
| --- | ---: | ---: | --- | ---: | ---: |
| ATL | 18 | 4 | DAL | 18 | 2 |
| BOS | 17 | 1 | DEN | 17 | 0 |
| BKN | 18 | 1 | GSW | 18 | 3 |
| CHA | 18 | 2 | HOU | 17 | 2 |
| CHI | 17 | 0 | LAC | 18 | 2 |
| CLE | 17 | 4 | LAL | 18 | 1 |
| DET | 18 | 1 | MEM | 19 | 1 |
| IND | 17 | 1 | MIN | 17 | 1 |
| MIA | 17 | 1 | NOP | 18 | 0 |
| MIL | 18 | 2 | OKC | 18 | 1 |
| NYK | 17 | 0 | PHX | 17 | 2 |
| ORL | 18 | 4 | POR | 17 | 1 |
| PHI | 17 | 1 | SAC | 18 | 3 |
| TOR | 17 | 2 | SAS | 17 | 2 |
| WAS | 18 | 2 | UTA | 18 | 0 |

Il confronto ESPN aveva 531 candidati. Orlando Robinson (CHI), Riley Minix (CLE),
Blake Wesley (LAC) e AK Okereke (LAL) non erano confermati dai roster ufficiali
NBA; per Minix e Wesley `commonplayerinfo` riportava inoltre `TEAM_ID=0`.
Queste quattro appartenenze ESPN non sono state accettate.

I conteggi sono uno snapshot verificato, non limiti o aspettative fisse per
caricamenti futuri. L'accesso a `playerindex` non equivale da solo al confronto
indipendente con i 30 roster: quest'ultimo e' stato eseguito nella verifica,
non a ogni richiesta del catalogo.

### Verifica dal Worker pubblicato

NBA Stats ha prodotto timeout e il CDN NBA ha risposto 403 dall'ambiente
Cloudflare. Il fallback ai roster NBA Content e' stato quindi verificato
anche in produzione, attraversando tutte le 11 pagine con richieste senza
riutilizzare risposte HTTP precedenti: **527 ID univoci, 30 squadre, 480 con
statistiche e 47 senza; zero appartenenze errate o mancanti** rispetto ai
roster ufficiali acquisiti.

Il roster Content di Utah conteneva anche Cam Thomas con `teamId` vuoto:
quella voce non dimostra un'appartenenza a Utah ed e' stata esclusa. Le 527
appartenenze valide coincidono con il confronto precedente, senza aggiungere
un giocatore soltanto perche' compare nella lista di un endpoint.

## Calendario e partite

- ESPN scoreboard: calendario per intervallo, con fino a quattro date richieste
  in parallelo e giorno precedente incluso per coprire il confine di fuso.
- NBA Stats `scheduleleaguev2`: snapshot stagionale usato nell'arricchimento.
- NBA CDN liveData: scoreboard e boxscore; i finali confermati aggiornano
  punteggi e stato nel calendario unificato.
- Le richieste HTTP caricano le fonti in parallelo con budget applicativo
  fino a due secondi per fonte; i dati disponibili restano utilizzabili come
  stale mentre i caricamenti proseguono. I refresh forzati non usano quel budget.
- Se tutte le fonti falliscono, un calendario vuoto non viene salvato come
  successo al posto di uno snapshot valido.

Le date del calendario sono riferite a `Europe/Rome`. Le partite programmate
mostrano `--`; uno score reale zero non viene nascosto. Il layout responsive
separa orario/informazioni dal matchup, evitando la compressione di squadre
e punteggi nelle schede affiancate.

## Partite recenti e Insights

`loadRecentGames(deps, 7)` considera oggi e i sei giorni italiani precedenti,
non le ultime sette partite. Usa la cache L1 `espn-recent-games:v3:<giorni>`,
deduplica i caricamenti e non legge o scrive KV.

A mezzanotte invalida la freschezza della finestra precedente: conserva le
partite stale ancora nell'intervallo ed esclude quelle ormai fuori finestra,
anche se ESPN fallisce. In assenza di dati utilizzabili il fallback opzionale
restituisce una lista vuota e registra il problema.

Insights usa, quando necessario, medie per partita delle gare finali con
punteggio disponibile negli ultimi sette giorni. Le etichette indicano questo
intervallo, senza chiamarlo "ultime sette partite".

## Loghi, foto e limiti

Gli URL asset usano `ak-static.cms.nba.com`, con headshot da 260x190.
Il frontend normalizza anche URL precedenti su `cdn.nba.com`, carica le immagini
in modo lazy e mostra il placeholder "N/D" quando non sono disponibili.
Una foto mancante non esclude un giocatore dal catalogo.

Le fonti non garantiscono SLA. Metadati stale, errori espliciti e valori `null`
sono parte del contratto, non autorizzano a creare informazioni mancanti.
La fase stagionale e le date postseason derivate dal codice restano euristiche.

Riferimenti: [API](./api.md), [architettura](./architecture.md),
[documentazione tecnica](./documentazione-tecnica.md), [deploy](../DEPLOY.md).
