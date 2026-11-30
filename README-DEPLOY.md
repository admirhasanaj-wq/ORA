# TIMEORA – Google Drive Backup (Cloudflare Pages + D1)

Questa consegna mantiene l'app HTML originale e sposta il flusso OAuth Drive nel backend. Il browser non riceve né conserva refresh token Google o client secret.

## 1. Struttura

```text
timeora/
├── index.html
├── package.json
├── wrangler.toml
├── migrations/
│   └── 0001_initial.sql
└── functions/
    ├── _lib/
    │   ├── auth.js
    │   ├── crypto.js
    │   ├── google.js
    │   └── http.js
    └── api/
        └── drive/
            ├── connect.js
            ├── callback.js
            ├── status.js
            ├── backup.js
            ├── restore.js
            └── disconnect.js
```

## 2. Requisiti

- Un progetto Google Cloud con Google Drive API abilitata.
- Il progetto Firebase usato dall'HTML (`timeora-adi`) e Firebase Authentication con provider Google attivo.
- Un progetto Cloudflare Pages.
- Un database Cloudflare D1.
- Node.js/npm e Wrangler per la distribuzione.

## 3. Google Cloud Console

1. Aprire Google Cloud Console e selezionare/creare il progetto.
2. Abilitare **Google Drive API**.
3. Configurare la schermata di consenso OAuth (nome app TIMEORA, email supporto e contatti).
4. Aggiungere gli utenti di test se l'app è in modalità Testing.
5. Creare credenziali OAuth Client ID di tipo **Web application**.
6. Aggiungere come URI di reindirizzamento autorizzato, esattamente:
   `https://IL-TUO-DOMINIO/api/drive/callback`
7. Salvare Client ID e Client Secret.
8. Lo scope richiesto dal backend è `https://www.googleapis.com/auth/drive.file` oltre a `openid email profile`.

L'URI di callback deve coincidere esattamente con `APP_ORIGIN + /api/drive/callback`, inclusi protocollo e dominio. In produzione usare HTTPS. La verifica OAuth di Google può richiedere la verifica dell'app/scope secondo le impostazioni del progetto e la distribuzione scelta.

### Firebase

- Verificare che Google sia abilitato in Authentication → Sign-in method.
- Aggiungere il dominio di produzione in Authentication → Settings → Authorized domains.
- `FIREBASE_PROJECT_ID` deve essere `timeora-adi`, corrispondente al progetto che emette gli ID token.
- La configurazione Firebase presente nel frontend contiene l'API key pubblica del progetto; non è il Google OAuth Client Secret. Proteggere comunque Firebase con le regole e le restrizioni appropriate.

## 4. Cloudflare D1

Creare il database:

```bash
npx wrangler d1 create timeora-db
```

Copiare il `database_id` restituito dentro `wrangler.toml`.

Applicare la migrazione:

```bash
npx wrangler d1 migrations apply timeora-db --remote
```

La migrazione crea:
- `oauth_states`: stati OAuth temporanei, nonce e PKCE verifier.
- `drive_connections`: associazione Firebase UID ↔ Google `sub`, email, refresh token cifrato, ID file e ultimo backup.

Eliminare periodicamente gli stati OAuth scaduti (ad esempio con una query D1 manuale o un cron dedicato):
```sql
DELETE FROM oauth_states WHERE expires_at < (strftime('%s','now') * 1000);
```

## 5. Variabili e segreti Cloudflare

Configurare nel progetto Pages → Settings → Variables and Secrets:

| Nome | Tipo | Valore |
|---|---|---|
| `APP_ORIGIN` | Variable | Origine pubblica, es. `https://timeora.example.com` (senza slash finale) |
| `FIREBASE_PROJECT_ID` | Variable | `timeora-adi` |
| `GOOGLE_CLIENT_ID` | Variable | Client ID OAuth Web di Google |
| `GOOGLE_CLIENT_SECRET` | Secret | Client Secret OAuth Google |
| `TOKEN_ENCRYPTION_KEY` | Secret | 32 byte casuali codificati Base64 |

Generare la chiave AES-256 su una macchina sicura:

```bash
openssl rand -base64 32
```

Non committare la chiave, il client secret o file `.env` nel repository. Se la chiave AES viene persa, i refresh token già cifrati nel D1 non potranno più essere decifrati e gli utenti dovranno ricollegare Google Drive. Se viene ruotata, prima decifrare e ricifrare i token con una procedura di migrazione.

Associare il binding D1 `DB` alla stessa base Pages (wrangler.toml oppure dashboard). Non creare un binding con un nome diverso.

In alternativa, da CLI (dopo avere collegato Wrangler al progetto Pages):

```bash
npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name timeora
npx wrangler pages secret put TOKEN_ENCRYPTION_KEY --project-name timeora
```

Le variabili non segrete si configurano dalla dashboard Pages oppure nella configurazione di ambiente del progetto.

## 6. Pubblicazione

1. Mettere `index.html`, `functions/`, `migrations/`, `package.json` e `wrangler.toml` nella root del repository.
2. Collegare il repository a Cloudflare Pages.
3. Per questo HTML statico non serve un comando di build; impostare la root del progetto e la directory di output secondo il repository (in questa consegna `.`).
4. Installare le dipendenze nel progetto (`npm install`) se si usa Wrangler localmente. Pages Functions importa `jose` da `package.json`.
5. Configurare il binding D1 `DB` e tutte le variabili/segreti.
6. Verificare che `APP_ORIGIN` sia il dominio finale HTTPS.
7. Pubblicare e controllare i log Pages Functions.

Per sviluppo locale:
```bash
npm install
npx wrangler pages dev . --d1 DB=IL_DATABASE_ID_D1
```
Configurare le variabili locali con `.dev.vars` (non committarlo) e utilizzare un redirect URI OAuth adatto all'ambiente locale registrato in Google Cloud Console.

## 7. Endpoint

Tutti gli endpoint applicativi, tranne la callback OAuth, richiedono un Firebase ID token nell'header `Authorization: Bearer ...`.

| Metodo | Endpoint | Funzione |
|---|---|---|
| POST | `/api/drive/connect` | Crea stato OAuth + PKCE e restituisce l'URL Google |
| GET | `/api/drive/callback` | Valida state/nonce, scambia il code e associa Google `sub` |
| GET | `/api/drive/status` | Stato collegamento e data ultimo backup |
| POST | `/api/drive/backup` | Crea o aggiorna il file JSON e verifica la rilettura |
| GET | `/api/drive/restore` | Legge il backup Drive dell'utente autenticato |
| POST | `/api/drive/disconnect` | Revoca il refresh token e rimuove l'associazione D1 |

## 8. Sicurezza e comportamento

- Il Firebase ID token viene verificato con le chiavi pubbliche Firebase, issuer e audience del progetto.
- Il backend associa l'utente autenticato al Google `sub` dopo aver verificato firma dell'ID token Google, audience, issuer, nonce, email verificata e corrispondenza email con l'account Firebase.
- Il `google_sub` è univoco in D1 e non può essere collegato a due UID Firebase.
- Il refresh token Google è cifrato AES-256-GCM con IV casuale e AAD; la chiave esiste solo come secret Cloudflare.
- Il browser riceve solo il Firebase ID token per le chiamate al proprio backend; non riceve access token o refresh token Drive.
- `drive.file` limita l'accesso ai file creati/aperti da TIMEORA. Il file creato è visibile nel normale Drive.
- D1 conserva l'ID del file: i backup successivi aggiornano lo stesso file.
- Il backend rilegge il contenuto dopo ogni upload e restituisce successo solo dopo la verifica.
- Il backend confronta `updatedAt` locale e remoto. Se il cloud è più recente, risponde 409 senza sovrascrivere. Solo il backup manuale può chiedere conferma esplicita all'utente e ritentare con `force=true`.
- Il ripristino frontend valida versione e contenuto, conserva una copia locale prima di scrivere e ripristina i valori precedenti se una scrittura locale fallisce.

## 9. Test di collaudo da eseguire

I test seguenti richiedono credenziali OAuth vere, un D1 remoto e due account Google distinti. Non sono dichiarati superati da questa consegna.

1. Accedere a TIMEORA con account Google A e collegare Drive.
2. Verificare che `TIMEORA-backup.json` appaia in My Drive.
3. Modificare un turno e controllare che venga aggiornato lo stesso `fileId`.
4. Accedere con account Google B e verificare che venga creato un file nel Drive B.
5. Verificare che B non possa leggere il file A tramite TIMEORA.
6. Cancellare i dati locali del browser B e ripristinare il backup B.
7. Revocare TIMEORA da Google Account → Security → Third-party apps e verificare che le chiamate falliscano in modo chiaro.
8. Verificare refresh token scaduto/revocato e nuovo collegamento OAuth.
9. Simulare offline, timeout e risposta API 5xx.
10. Provare il conflitto con un backup remoto più recente: il backup manuale deve chiedere conferma prima di sostituirlo.
11. Provare ripristino con JSON malformato e verificare che localStorage resti invariato.
12. Verificare turni, pause, storico, gestione lavori, riepilogo annuale, PDF, CSV, lingue, temi e layout mobile/desktop.

## 10. Note operative

- La revoca elimina il collegamento e il refresh token cifrato da D1, ma non cancella il file personale già creato nel Google Drive dell'utente.
- Se il file viene eliminato manualmente da Drive, il successivo backup ne crea uno nuovo.
- TIMEORA non esegue backup automatici e non carica dati su Drive quando l'utente modifica o salva i turni.
- Il collegamento a Google Drive autorizza l'accesso ma non crea né aggiorna alcun backup. Il file viene creato o aggiornato soltanto quando l'utente preme **Backup ora** oppure l'icona **Backup** nella barra principale.
- Il ripristino avviene soltanto su richiesta esplicita dell'utente. Il backup JSON locale (Salva backup JSON / Importa backup) resta separato dal backup Google Drive.
- I conflitti non sovrascrivono automaticamente dati remoti più recenti: il backup manuale chiede conferma prima di sostituirli.
