# Deploy di test (preview) — proposta

Obiettivo: provare una modifica del backend **prima** di metterla in
produzione, invece di deployare ogni fix direttamente sul Worker live.

## Opzione A (consigliata): versione preview dello stesso Worker

Cloudflare Workers supporta le **versioni** con preview URL: si carica una
nuova versione del Worker `nba-api` **senza** promuoverla al traffico di
produzione (deployment al 100% resta sulla versione attuale) e la si testa
dal suo preview URL dedicato
(`<version>-nba-api.<account>.workers.dev`, previews già abilitate sul
Worker). Se la verifica passa, si promuove quella stessa versione al 100%
(deployment); se no, si scarta e la produzione non è mai stata toccata.
Il rollback resta il deployment sulla versione precedente.

- Pro: stesso codice/bindings/vars/secret della produzione, zero risorse
  nuove, promozione e rollback sono un cambio di deployment, cron invariati
  (i cron girano solo sulla versione in produzione).
- Contro: condivide il KV di produzione (`NBA_CACHE`): una preview che
  scrive snapshot può inquinare la cache live. Mitigazione: in preview
  testare soprattutto GET; per fix che cambiano chiavi/formato cache usare
  chiavi versionate (già la prassi: `team-detail:v5`, ecc.) o l'opzione B.
- Quota free plan: le richieste preview contano nella stessa quota account
  (100k richieste/giorno Workers, KV letture/scritture condivise); per il
  traffico di test di questo sito è irrilevante.
- Frontend: GitHub Pages pubblica solo `main`. Per provare la preview dal
  browser senza pubblicare nulla: build locale con
  `VITE_API_BASE_URL=<preview-url> npm run build --workspace frontend` e
  `npm run preview --workspace frontend`, oppure chiamate dirette
  all'API preview (curl) per la verifica endpoint. `FRONTEND_ORIGIN`/CORS:
  l'origine Pages è già consentita; per `localhost:5173` è già in allowlist.

Flusso proposto per ogni PR backend:

1. PR + CI `verify` verde.
2. Upload versione preview (0% traffico) dal commit della PR, annotata con
   SHA e numero PR.
3. Verifica su preview URL: endpoint toccati, tempi, coerenza dati.
4. Merge PR → promozione della stessa versione al 100% (o nuovo upload da
   `main` se il merge cambia lo SHA) → verifica live breve.
5. Rollback: deployment sulla versione precedente.

Nota implementativa: l'upload attuale via API (`PUT .../workers/scripts`)
promuove subito al 100%. Per la preview serve l'endpoint versioni
(`POST .../workers/scripts/nba-api/versions`, multipart come ora) senza
creare un deployment, poi `POST .../deployments` per promuovere. Da
implementare nello script di deploy alla prossima occasione, con
approvazione: nessuna risorsa nuova va creata per provarlo.

## Opzione B: Worker separato `nba-api-preview`

Worker distinto con il KV preview già esistente
(`preview_id` in `backend/wrangler.toml`), stesse vars, **niente cron**,
nessun secret necessario (quello presente in produzione è inutilizzato).

- Pro: isolamento totale, anche del KV; si può rompere senza rischi.
- Contro: una risorsa in più da mantenere allineata (vars/bindings), dati
  cache freddi/diversi dalla produzione (i cron non lo alimentano, quindi
  snapshot standings/calendario possono mancare o essere vecchi: la preview
  non è fedele), quota comunque condivisa a livello account.
- Config di esempio inerte: `backend/wrangler.preview.toml.example`
  (non viene letto da wrangler finché non viene rinominato/copiato).

## Raccomandazione

Opzione A per i fix normali (fedeltà massima, zero manutenzione), opzione B
solo per cambi che riscrivono formato/chiavi cache o snapshot in modo
incompatibile. In entrambi i casi il frontend di test è una build locale
puntata alla preview; Pages resta solo produzione da `main`.
