# Desplegar el client web a Render

Aquest fork del client web ja porta tot el que cal perquè Render el munti com un
servei únic (servidor Node + estàtics). El WebSocket de `/api/signaling` el
serveix el mateix procés, així que no cal cap servei addicional.

## 1. Puja el codi al teu repositori

Des del directori del client web:

```bash
git remote add personal https://github.com/litus007/opennow-web.git
git push personal HEAD:main
```

(Crea abans el repositori buit `opennow-web` al teu compte de GitHub. El remot
`origin` apunta al repositori original; no hi tens permís d'escriptura.)

## 2. Fes que les sessions sobrevisquin als desplegaments

El disc del pla free de Render és efímer: esborra el contenidor a cada
desplegament i a cada despertar. Les sessions (tokens NVIDIA i propietat dels
seients) no hi poden viure, o tothom torna a la pantalla d'inici cada cop. El
servidor les desa en una petita base de dades Redis per HTTP quan troba aquestes
dues variables:

| Variable | Valor |
| --- | --- |
| `LITSNOW_REDIS_REST_URL` | l'URL REST de la base de dades, `https://...upstash.io` |
| `LITSNOW_REDIS_REST_TOKEN` | el token REST (`AX...`) |

Passos (gratuït, sense targeta):

1. Entra a <https://console.upstash.com> i crea una base de dades Redis a la
   regió **eu-central-1** (Frankfurt, la mateixa que Render) amb el pla free.
2. Obre la base de dades → pestanya **REST API** → **Copy** dels dos valors
   (`UPSTASH_REDIS_REST_URL` i `UPSTASH_REDIS_REST_TOKEN`). Els noms
   `UPSTASH_*` també funcionen, així que pots enganxar-los tal qual.
3. Render → servei `litsnow-web` → **Environment** → afegeix les dues variables
   amb aquests noms i desa. Render redesplega sol.

El pla free d'Upstash permet 500.000 ordres al mes; cada petició de `/api/*`
fa una lectura i, quan canvia l'estat, una escriptura: de sobres per a un ús
personal.

Alternativa: pla `starter` de Render + disc persistent (`disk:` a
`render.yaml`, muntat per exemple a `/var/data`) i
`LITSNOW_SESSION_DIR=/var/data/sessions`; llavors no cal Redis. El disc de
Render no es pot muntar al pla free.

## 3. Crea el servei a Render

1. **New → Blueprint** i tria el repositori que acabes de pujar.
2. Render llegeix `render.yaml` i proposa el servei `litsnow-web` (pla free,
   regió Frankfurt, health check `/api/health`). Demanarà els dos valors de
   Redis: enganxa-hi els d'Upstash i aplica el blueprint.
3. `SESSION_SECRET` la genera Render una sola vegada i la manté entre
   desplegaments; no l'has de tocar (si la canvies, tothom queda desconnectat).

El pla free s'adorm al cap de 15 minuts sense visites i la primera petició
després triga uns 30-60 segons a respondre. Amb les sessions a Redis, adormir-se
o redesplegar ja no tanca la sessió de ningú.

## 4. Variables

| Variable | Valor |
| --- | --- |
| `NODE_ENV` | `production` (al blueprint) |
| `SESSION_SECRET` | generada per Render |
| `LITSNOW_REDIS_REST_URL` | URL REST d'Upstash |
| `LITSNOW_REDIS_REST_TOKEN` | token REST d'Upstash |
| `OPENNOW_ORIGIN` | opcional: si no hi és, s'usa `RENDER_EXTERNAL_URL` |
| `OPENNOW_DATA_DIR` | `/tmp/opennow-data` (memòria cau de catàleg i miniatures) |

Si canvia el nom del servei o hi poses domini propi, defineix `OPENNOW_ORIGIN`
amb l'origen públic exacte (`https://...`, sense barra final): la comprovació
d'origen del WebSocket és estricta. La memòria cau de catàleg sí que pot quedar
en un directori temporal: es reconstrueix sola.

## 5. Comprovacions

```bash
curl -s https://<servei>.onrender.com/api/health
```

Al log d'arrencada hi ha d'aparèixer:

```
[Session] Server-side sessions in redis <host>.
[Session] Sessions are stored remotely and survive deploys, restarts and sleep.
```

Obre `https://<servei>.onrender.com`, inicia sessió amb el QR i mira que el
WebSocket de `/api/signaling` no es tanqui amb codi 4401 (sessió absent). Fes un
desplegament o espera que el servei s'adormi: en tornar, la sessió s'ha de
mantenir. Rotar `SESSION_SECRET` desconnecta tothom a l'instant.
