# Preview isolata della dashboard

Anche una GET può aggiornare KV in background. Per testare refresh e
snapshot usare la configurazione locale dedicata, senza binding remoti,
segreti o trigger automatici. Dalla radice del repository in PowerShell
avviare il Worker e poi il frontend in due terminali.

```powershell
npx wrangler dev --local --config backend/wrangler.preview.toml --port 8793 --persist-to backend/.wrangler/audit --test-scheduled
```

```powershell
$env:VITE_API_BASE_URL = "http://127.0.0.1:8793"
npm run dev --workspace frontend
```

Per una prova a freddo scegliere una directory di persistenza nuova.
Per verificare il recupero fra isolate riavviare con la stessa directory.
I provider sono reali. Un solo job calendario rigenera al massimo un mese
ESPN e può restituire dati parziali durante il popolamento.

```powershell
$origin = "http://127.0.0.1:8793"
foreach ($cron in @("0 */6 * * *", "*/2 * * * *", "0 0 * * *")) {
  $encoded = [uri]::EscapeDataString($cron)
  Invoke-RestMethod "$origin/__scheduled?cron=$encoded"
}
Invoke-RestMethod "$origin/api/health" | ConvertTo-Json -Depth 6
```

`ok` indica la disponibilità HTTP. `isolateProviders` riguarda il singolo
isolate. I record `refresh` in KV vengono salvati alla fine di ogni job.
Un record assente indica che manca evidenza di esecuzione. Un arresto
prima della scrittura richiede l'esame dei log Cloudflare. Confrontare
`success` e `failure` per interpretare `lastFailureReason`. La sola
telemetria comporta fino a 725 scritture al giorno con i cron previsti.
Controllare la quota complessiva prima di un rilascio.

## Preview remota

Usare un Worker distinto con un namespace KV dedicato e trigger
separati. Il file `backend/wrangler.preview.toml` serve esclusivamente
alla simulazione locale. Verificare i binding effettivi prima di eseguire
richieste remote. Una versione che condivide KV con la produzione può
modificare gli snapshot live. La pubblicazione su Pages da `main` e la
promozione del Worker sono operazioni separate, entrambe soggette ad
autorizzazione.

## Risultati dell'audit del 21 dicembre 2026

Base `739639b`, simulazione locale Wrangler e provider reali, retry
disabilitati in preview. Nessuna pubblicazione. Nel Worker pubblico
il calendario senza filtri rispondeva 503, mentre con `from` e `to`
risultavano 206 partite a dicembre e 7 il 21. La classifica pubblica
aveva `updatedAt=2026-12-21T08:57:08.022Z` e `stale=true`.

Verifica Cloudflare esterna: i tre cron sono attivi, ma il Worker di
produzione era ancora alla revisione `834bae0` (PR #11), nonostante
`main` fosse a `739639b`. La classifica risultava stale e il calendario
senza filtri rispondeva 503. Nessun deploy di produzione è stato eseguito.

- In locale, senza KV, il vecchio calendario falliva in 6,33 s con
  timeout di `scheduleleaguev2`, live 403 e nessun blocco ESPN.
  Il limite implicito a oggi escludeva la chiave mensile completa.
  Con la correzione la prima risposta parziale includeva 7 gare.
- Dopo il popolamento, 1.297 ID distinti, 66 gare di preseason, finale
  di NBA Cup e 1.230 di regular season. Le 424 finali di regular season
  ricostruivano tutti i record. Confronto di giorno e mese in Europe/Rome
  per ID, squadre, istante UTC, stato e punteggi senza differenze.
- Per 30 squadre W/L, seed, ultime dieci e serie coincidevano con ESPN.
  Il controllo ha individuato la finale di NBA Cup, evento 401909456,
  conteggiata nella forma di Boston e San Antonio prima della correzione.
- Tutti i 527 ID del catalogo erano distinti. Confronto per nome
  normalizzato e squadra sui 30 roster ESPN. Tre nomi aggiuntivi su ESPN
  erano assenti anche nei roster NBA Content corrispondenti, Kevin McCullar
  Jr. (Toronto), Lawson Lovering (Memphis), AK Okereke (Lakers).
- Ultima lettura alle 21:58 UTC circa. Classifica verificata alle
  21:48:38 UTC, calendario parziale con fonte più vecchia alle 21:46:30,
  home parziale alle 21:37:38. Live 403, richieste Base e Advanced di
  `leaguedashteamstats` interrotte dopo circa 6 s. I tre job locali hanno
  riportato rispettivamente `live-source,teams`, `calendar-partial` e
  `teams`. Consultare i log Cloudflare per la causalità in produzione.

Tempi in ms di due richieste consecutive per endpoint su una seconda
istanza con KV inizialmente vuoto. Le dipendenze condivise possono essere
già presenti. Campione singolo, senza simulazione della latenza globale.

| Endpoint | Prima | Seconda |
| --- | ---: | ---: |
| Classifica | 8698 | 93 |
| Calendario parziale (7 gare) | 2762 | 95 |
| Home parziale | 4132 | 2065 |
| Celtics 1610612738 | 3810 | 153 |
| Tatum 1628369 | 6258 | 83 |

La lettura a caldo di 1.297 gare nella prima istanza ha richiesto 756 ms.
In Chrome headless la home e la classifica mostravano 30 righe e il logo
locale decodificato. Test, typecheck e build dei due workspace superati
con 116 test backend e 22 frontend.
