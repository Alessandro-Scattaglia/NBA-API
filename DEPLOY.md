# Procedura prima del deploy

Questa guida indica cosa eseguire prima di fare push su `main`.

## Stato verificato prima della pubblicazione

Il 30 novembre 2026, sull'ultima revisione del codice applicativo, sono passati:

- 85 test backend e 14 test frontend;
- typecheck di entrambi i workspace;
- build backend TypeScript e build frontend TypeScript/Vite;
- `git diff --check`.

Sono state verificate localmente anche la paginazione dei 527 giocatori e
la leggibilita' del calendario da 320 a 1920 px. I conteggi dei giocatori sono
uno snapshot delle fonti ufficiali, non un valore da imporre al codice.
Queste verifiche non certificano la raggiungibilita' dei provider da Cloudflare:
controllarla dopo il deploy, prima di pubblicare il frontend.
Nessun deploy o push viene eseguito dai comandi di test, typecheck e build.

## Requisiti prima dei controlli

```bash
node --version
npm --version
```

Usare Node.js **22.12 o successivo** e npm **10 o successivo**. Wrangler non si
avvia con Node 20, anche se test e build possono riuscire. Aggiornare Node prima
di eseguire `npm run dev` o il deploy del backend.

In PowerShell, se l'esecuzione di `npm.ps1` e' bloccata dalla policy, usare
`npm.cmd` e `npx.cmd` al posto di `npm` e `npx`, senza modificare la policy.
Se Wrangler non e' autenticato, eseguire prima:

```bash
npx wrangler login
```

Per aprire il link nel browser in cui e' gia' attivo l'account, senza avviare
quello predefinito:

```bash
npx wrangler login --browser=false
```

Copiare l'URL OAuth stampato da Wrangler nel browser desiderato e completare
l'autorizzazione. Se `node` o `npm` non sono riconosciuti, rendere disponibile
Node.js 22.12+ nel PATH e riaprire il terminale prima di continuare.

Il Worker esistente ha gia' i binding KV in `backend/wrangler.toml`: un normale
aggiornamento non richiede nuovi namespace, cancellazioni della cache o modifiche
agli ID. Non aggiungere credenziali o token al repository.

## Regola principale

- Il **frontend** viene pubblicato automaticamente da GitHub Pages dopo un push su
  `main`.
- Il **backend** non viene pubblicato automaticamente: va eseguito Wrangler
  manualmente.
- Non esiste un comando `npm run deploy` per il frontend.

## Modifiche solo frontend

Dalla root del repository:

```bash
npm run typecheck --workspace frontend
npm run test --workspace frontend
npm run build --workspace frontend
npm run preview --workspace frontend
```

Con il preview aperto, verificare:

- home;
- `/standings`;
- `/players`;
- `/insights`;
- una pagina di dettaglio giocatore o squadra;
- layout su larghezza desktop, tablet e telefono;
- refresh diretto delle pagine interne.

Il preview standard usa la base `/`: aprirlo all'URL stampato da Vite. Il prefisso
`/NBA-API/` viene impostato dal workflow per GitHub Pages e va verificato sul sito
pubblico, oppure in un preview compilato esplicitamente con
`VITE_BASE_PATH=/NBA-API/`. Non usare i percorsi di produzione nel preview standard.

Se tutto funziona, fermare il preview, controllare il diff e pubblicare:

```bash
git diff --check
git status
git add <file-modificati>
git commit -m "Descrizione della modifica"
git push origin main
```

Non usare `git add .` alla cieca: controllare prima `git status` e non includere
file temporanei di `.wrangler/`, `dist/`, log o segreti.

Il workflow `.github/workflows/deploy.yml` eseguirà build e deploy su GitHub
Pages. Attendere che la GitHub Action termini con successo prima di verificare
il sito pubblico.

## Modifiche solo backend

Eseguire:

```bash
npm run typecheck --workspace backend
npm run test --workspace backend
npm run build --workspace backend
```

Per verificare localmente anche le API (Wrangler usa la porta `4001`, già
configurata nel comando `dev` del backend):

```bash
npm run dev --workspace backend
```

In un secondo terminale controllare almeno:

```bash
curl http://127.0.0.1:4001/api/health
curl http://127.0.0.1:4001/api/standings
curl http://127.0.0.1:4001/api/players
curl http://127.0.0.1:4001/api/insights
```

Se i controlli sono corretti, pubblicare il Worker:

```bash
npm run deploy --workspace backend
```

Questo comando è il deploy del backend: non aggiorna GitHub Pages e non richiede
un nuovo deploy frontend se il frontend già usa lo stesso URL del Worker tramite
`VITE_API_BASE_URL`.

Usare l'URL realmente stampato da Wrangler per verificare le API pubbliche:

```bash
curl https://<worker-pubblico>/api/health
curl https://<worker-pubblico>/api/standings
curl https://<worker-pubblico>/api/players
curl https://<worker-pubblico>/api/insights
```

`/api/health` conferma che il Worker risponde, non che tutti i provider funzionino.
Per `/api/players`, controllare `data.total`, `data.pageSize`, `data.items` e
`meta.stale`: la prima pagina contiene al massimo 50 giocatori, non tutto il
catalogo. L'ultima verifica locale ha restituito 527 giocatori; eventuali
differenze vanno confrontate con i roster ufficiali aggiornati.

La nuova chiave `players-catalog:v3-official-rosters:<stagione>` non riutilizza
i vecchi cataloghi basati soltanto sulle statistiche. Il primo caricamento puo'
quindi essere a cache fredda. Se i provider non sono accessibili dal Worker,
un 503 esplicito non va considerato un deploy verificato: leggere i log e
risolvere la causa prima del push frontend. Non ripristinare il vecchio elenco
parziale e non impostare a zero le statistiche mancanti.

Il catalogo usa ora l'indice ufficiale sul CDN NBA come prima fonte, con controllo
della stagione, poi NBA Stats e i roster ufficiali NBA Content, con
`commonteamroster` come ulteriore fallback. Nella verifica del 30 novembre 2026,
Stats andava in timeout e il CDN restituiva 403 dal Worker; NBA Content ha
permesso di verificare tutte le 11 pagine pubbliche e le 527 appartenenze corrette.
Le statistiche Stats restano opzionali: si usano anche le metriche stagionali
pubblicate dall'indice e dai roster, senza inventare presenze o valori assenti.
La presenza di un 200 sui dati non garantisce che ogni provider sia sano:
classifiche e altri dataset possono continuare a essere serviti stale.

Poi fare commit e push:

```bash
git diff --check
git status
git add <file-modificati>
git commit -m "Descrizione della modifica"
git push origin main
```

## Modifiche a frontend e backend insieme

Usare questo ordine:

1. Installare le dipendenze solo se è cambiato `package.json` o
   `package-lock.json`:

   ```bash
   npm install
   ```

2. Eseguire tutti i controlli:

   ```bash
   npm run typecheck
   npm run test
   npm run build
   git diff --check
   ```

   `npm run lint` e' disponibile, ma attualmente stampa soltanto che i linter
   non sono configurati: non costituisce una verifica aggiuntiva del codice.

3. Avviare il test locale completo:

   ```bash
   npm run dev
   ```

   Verificare che il frontend a `http://127.0.0.1:5173` carichi i dati dal
   backend locale e provare almeno classifica, lista giocatori e dettaglio
   giocatore.

4. Pubblicare prima il backend:

   ```bash
   npm run deploy --workspace backend
   ```

5. Verificare l'URL pubblico del Worker con `/api/health`, `/api/standings`,
   `/api/players` e `/api/insights`.

6. Controllare che il secret GitHub Actions `VITE_API_BASE_URL` contenga
   esattamente l'URL pubblico del Worker, incluso `https://`.

7. Fare commit e push su `main`:

   ```bash
   git fetch origin
   git branch --show-current
   git diff --check
   git status
   git add <file-modificati>
   git commit -m "Descrizione della modifica"
   git push origin main
   ```

   Verificare che il branch sia `main` e non sia indietro o divergente rispetto
   a `origin/main`. In caso contrario integrare le modifiche remote prima del
   push, senza usare force push. Includere anche i nuovi file di codice, test
   e documentazione; controllare `git diff --cached --stat` prima del commit.

8. Attendere il completamento della GitHub Action. Poi verificare il sito
   pubblico su home, classifica, giocatori, dettaglio giocatore e refresh diretto
   delle rotte interne.

## Quale comando aggiorna cosa

| Modifica | Comando necessario |
| --- | --- |
| Solo frontend | `git push origin main`; GitHub Actions pubblica GitHub Pages |
| Solo backend | `npm run deploy --workspace backend` |
| Frontend e backend | prima `npm run deploy --workspace backend`, poi `git push origin main` |

`npm run build`, `npm run test` e `npm run typecheck` verificano il codice ma non
pubblicano nulla. `npm run dev` avvia solo l'ambiente locale.

## Checklist rapida

Prima del push:

- [ ] `npm run typecheck`
- [ ] `npm run test`
- [ ] `npm run build`
- [ ] verifica locale delle pagine interessate
- [ ] `git diff --check`
- [ ] nessun file temporaneo o segreto nel diff
- [ ] nuovi file e documentazione inclusi nello staging
- [ ] branch `main` allineato al remoto, senza force push

Se cambia il backend:

- [ ] `npm run deploy --workspace backend`
- [ ] verifica delle API pubbliche
- [ ] secret `VITE_API_BASE_URL` corretto

Dopo il push:

- [ ] GitHub Action Pages completata con successo
- [ ] sito pubblico aperto
- [ ] refresh diretto di `/NBA-API/standings`
- [ ] refresh diretto di `/NBA-API/players`
- [ ] verifica della pagina Analisi e dell'endpoint `/api/insights`
- [ ] verifica di una pagina dettaglio
- [ ] Players: totale, navigazione fino all'ultima pagina e statistiche mancanti
  mostrate come assenti, non come zeri
- [ ] calendario: orari, risultati ed etichette leggibili su mobile e desktop;
  partite programmate senza punteggi fittizi

Per contratti HTTP, errori 503, cache stale e fonti dei roster consultare
[API](./docs/api.md) e [Fonti dati](./docs/data-sources.md).
