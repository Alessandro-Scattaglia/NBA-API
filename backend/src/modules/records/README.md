# Records

Da root con Node 22.12 si esegue `node --experimental-strip-types scripts/backfill.cjs`. Il backfill copre le giornate ESPN dal 16 ottobre al 27 dicembre 2026. Per ripetere una giornata con un nuovo scoreboard si può spostare il relativo JSON fuori da `scripts/.records-cache`. I download sono riutilizzati e il seed viene scritto solo dopo avere verificato tutti i tabellini. I dati provengono dallo [scoreboard ESPN](https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261225) e dai [boxscore ESPN](https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=401937104). Le date seguono il fuso di New York. Sono escluse preseason, finale NBA Cup e postseason.

Il job daily legge i mesi ESPN del calendario e le due giornate più recenti. Le finali già elaborate sono indicizzate per ID ESPN. Il job conserva i punteggi per ricalcolare anche le strisce in caso di recuperi fuori ordine. Al massimo 16 tabellini per esecuzione, quattro in parallelo. Se manca un tabellino, la finale resta in attesa e il dataset risulta stale fino al recupero. Anche dopo 36 ore senza modifiche viene segnalato stale. Il seed copre la stagione 2026-27 ed è il fallback quando manca la chiave della stagione corrente.

## All-time di regular season

Dieci prestazioni per categoria, incluse più gare dello stesso giocatore. A parità al limite della decima posizione si mantiene l'ordine della fonte. Le righe di Land of Basketball riportano l'anno di fine stagione, quelle StatMuse la data USA. Verifica del 27 dicembre 2026.

- Land of Basketball, [punti](https://www.landofbasketball.com/single_game_records/points_season.htm) e [triple](https://www.landofbasketball.com/single_game_records/3_pointers_season.htm)
- StatMuse, [rimbalzi](https://www.statmuse.com/nba/ask/most-rebounds-in-a-single-game-by-a-player), [assist](https://www.statmuse.com/nba/ask/most-assists-in-a-single-game-by-a-player), [rubate](https://www.statmuse.com/nba/ask/most-steals-in-a-single-game-by-a-player) e [stoppate](https://www.statmuse.com/nba/ask/most-blocks-in-a-single-game-by-a-player)

Il flag `newRecord` indica una prestazione superiore al primo valore storico della categoria. La tabella storica resta immutata.

## Leader di media

Home e Leader richiedono almeno il 70% delle partite della squadra attuale, arrotondato per eccesso. Senza bilancio disponibile o a zero partite si richiede almeno una presenza. Le medie recuperate dallo snapshot precedente sono segnalate separatamente dalla scadenza del catalogo.
