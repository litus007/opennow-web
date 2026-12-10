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
servidor les desa en una taula de Supabase quan troba aquestes dues variables:

| Variable | Valor |
| --- | --- |
| `SUPABASE_URL` | l'URL del projecte, `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | la clau de servei (o una de nova `sb_secret_…`) |

La clau de servei és **secreta i només del servidor**: mai al navegador ni a
l'APK (salta RLS a posta). Si la teva clau nova es diu `SUPABASE_SECRET_KEY`,
també s'accepta aquest nom. El nom de la taula es pot canviar amb
`LITSNOW_SUPABASE_TABLE` (per defecte `litsnow_sessions`).

### Crear la taula

Al **SQL Editor** del projecte de Supabase (una vegada):

```sql
create table if not exists public.litsnow_sessions (
  id text primary key,
  snapshot jsonb not null,
  expires_at timestamptz not null
);

create index if not exists litsnow_sessions_expires_at_idx
  on public.litsnow_sessions (expires_at);

-- Ningú no hi arriba amb la clau pública: només el servidor, amb la de servei.
alter table public.litsnow_sessions enable row level security;

-- Els projectes nous no donen permisos automàtics a les taules creades
-- aquí, així que cal dir-ho explícitament.
grant select, insert, update, delete on public.litsnow_sessions to service_role;
```

No calen polítiques: amb RLS activada i cap política, la clau `anon` no pot
llegir ni escriure res, i la clau de servei se salta RLS. El servidor esborra
soles les files caducades en arrencar.

### Posar les variables a Render

Render → servei `litsnow-web` → **Environment** → afegeix `SUPABASE_URL` i
`SUPABASE_SERVICE_ROLE_KEY` → desa. Render redesplega sol. El blueprint també
les demana (`sync: false`), així que pots enganxar-les quan aplica el blueprint.

Al log d'arrencada hi ha d'aparèixer:

```
[Session] Server-side sessions in supabase <ref>.supabase.co/litsnow_sessions.
[Session] Sessions are stored remotely and survive deploys, restarts and sleep.
[Session] Supabase table litsnow_sessions is reachable; sessions are stored there.
```

Si la taula no existeix o la clau és dolenta, la tercera línia és un avís amb
l'error exacte de Supabase en lloc de fer veure que tot va bé.

### Si surt `permission denied for table litsnow_sessions`

Vol dir que la clau que hi ha a `SUPABASE_SERVICE_ROLE_KEY` és la **pública**
(`anon`), no la de servei. Supabase respon `401` amb el codi `42501` i un
`hint` que parla de fer `GRANT … TO anon`: no el segueixis, la clau correcta és
una altra.

1. Supabase → **Settings → API keys**.
2. Copia la clau **secret** (`sb_secret_…`) o, si el projecte encara fa servir
   les claus antigues, la de **`service_role`** (un JWT llarg). Mai la
   `anon` ni la `sb_publishable_…`.
3. Render → `litsnow-web` → **Environment** → canvia el valor de
   `SUPABASE_SERVICE_ROLE_KEY` → desa i deixa que redesplegui.

Amb la clau pública el servidor no arrenca el magatzem de Supabase: ho avisa
al log (`The Supabase key in the environment is the public "anon" key…`) i
escriu les sessions al disc mentre no la canviis.

### Si surt `permission denied … TO service_role`

Ara la clau és la bona, però la taula no dona permisos al rol `service_role`.
Passa en els projectes nous de Supabase, que no apliquen permisos automàtics a
les taules creades al SQL Editor. Al **SQL Editor**:

```sql
grant select, insert, update, delete on public.litsnow_sessions to service_role;
```

Al cap d'un minut `/api/health` ha de passar a `"ok": true` sol, sense
redesplegar: la comprovació fallida es reintenta en segon pla.

### Alternatives

- **Redis REST** (Upstash i compatibles): `LITSNOW_REDIS_REST_URL` +
  `LITSNOW_REDIS_REST_TOKEN` (o els noms `UPSTASH_*`). Té prioritat sobre
  Supabase si hi és.
- **Disc persistent**: pla `starter` de Render (el free no admet discs) amb
  `disk:` a `render.yaml` muntat a `/var/data` i
  `LITSNOW_SESSION_DIR=/var/data/sessions`.

Ordre de selecció: Redis → Supabase → directori local.

## 3. Crea el servei a Render

1. **New → Blueprint** i tria el repositori que acabes de pujar.
2. Render llegeix `render.yaml` i proposa el servei `litsnow-web` (pla free,
   regió Frankfurt, health check `/api/health`). Demanarà les dues variables de
   Supabase: enganxa-hi les del projecte i aplica el blueprint.
3. `SESSION_SECRET` la genera Render una sola vegada i la manté entre
   desplegaments; no l'has de tocar (si la canvies, tothom queda desconnectat).

El pla free s'adorm al cap de 15 minuts sense visites i la primera petició
després triga uns 30-60 segons a respondre. El servidor ho evita sol: mentre
el procés viu, toca el seu propi `/api/health` cada 10 minuts (secció 6). Amb
les sessions a Supabase, adormir-se o redesplegar ja no tanca la sessió de
ningú.

## 4. Variables

| Variable | Valor |
| --- | --- |
| `NODE_ENV` | `production` (al blueprint) |
| `SESSION_SECRET` | generada per Render |
| `SUPABASE_URL` | URL del projecte de Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | clau de servei (o `SUPABASE_SECRET_KEY`) del projecte |
| `OPENNOW_ORIGIN` | opcional: si no hi és, s'usa `RENDER_EXTERNAL_URL` |
| `OPENNOW_DATA_DIR` | `/tmp/opennow-data` (memòria cau de catàleg i miniatures) |
| `LITSNOW_KEEPALIVE` | opcional: `off` atura el toc automàtic de la secció 6 |
| `LITSNOW_KEEPALIVE_INTERVAL_MS` | opcional: cada quant toca el lloc (per defecte `600000`) |
| `LITSNOW_ALERT_WEBHOOK` | opcional: webhook de xat on arriben els avisos (secció 7) |
| `LITSNOW_ALERT_COOLDOWN_MS` | opcional: cada quant es pot repetir un avís idèntic (per defecte `1800000`) |

Si canvia el nom del servei o hi poses domini propi, defineix `OPENNOW_ORIGIN`
amb l'origen públic exacte (`https://...`, sense barra final): la comprovació
d'origen del WebSocket és estricta. La memòria cau de catàleg sí que pot quedar
en un directori temporal: es reconstrueix sola.

## 5. Comprovacions

```bash
curl -s https://<servei>.onrender.com/api/health
```

La resposta diu on viuen les sessions, sense haver de mirar els logs:

```json
{
  "ok": true,
  "build": "3201a2cb2c97",
  "sessions": {
    "store": "supabase",
    "location": "supabase <ref>.supabase.co/litsnow_sessions",
    "durable": true,
    "ok": true,
    "checkedAt": "2026-12-09T18:55:00.000Z"
  }
}
```

`store` és `supabase`, `redis`, `files` o `memory`; `durable` diu si la
sessió sobreviu a un desplegament. Si `ok` és `false`, el camp `error` porta
un resum curt del motiu real, per exemple
`permission denied for table litsnow_sessions — run the GRANT in RENDER.md`
o `cannot reach the project at <ref>.supabase.co`. El detall
sencer queda als logs de Render. La comprovació no espera
la xarxa: torna l'últim resultat i, si falla, el reintenta en segon pla un cop
per minut.

Obre `https://<servei>.onrender.com`, inicia sessió amb el QR i mira que el
WebSocket de `/api/signaling` no es tanqui amb codi 4401 (sessió absent). Fes un
desplegament: en tornar, la sessió s'ha de mantenir. Rotar `SESSION_SECRET`
desconnecta tothom a l'instant.

Per veure-ho des de Supabase, a **Table Editor** → `litsnow_sessions` hi ha
d'haver una fila per navegador connectat, amb el `snapshot` i la data de
caducitat.

## 6. Que no s'adormi

El pla free de Render atura el servei al cap de 15 minuts sense trànsit. La
primera visita després espera l'arrencada sencera (uns 30-60 segons) i sembla
que el web no va.

El servidor ho evita mentre el procés és viu: en arrencar, i cada 10 minuts
després, demana el seu propi `https://<servei>.onrender.com/api/health`. Això
compta com a trànsit, així que el comptador d'inactivitat no arriba mai als 15
minuts. Al log de Render hi surt:

```
[KeepAlive] Touching https://<servei>.onrender.com/api/health every 10 min so the free instance never idles out.
[KeepAlive] https://<servei>.onrender.com/api/health answered; the instance stays awake.
```

L'origen surt d'`OPENNOW_ORIGIN` i, si no hi és, de `RENDER_EXTERNAL_URL`, que
Render ja defineix sol. No cal configurar res. Es pot aturar amb
`LITSNOW_KEEPALIVE=off` i canviar el ritme amb `LITSNOW_KEEPALIVE_INTERVAL_MS`
(mínim 30000; no el posis per sobre de `900000`, o el servei s'adorm igual).

Tres límits, perquè ho sàpigues:

- Només funciona mentre el procés és viu. Si el servei ja s'ha aturat, res de
dins no el pot despertar.
- Manté la instància encesa tot el mes: unes 730 hores de les 750 que dona el
  pla free. Amb un sol servei hi cap; no posis dos serveis amb aquest toc.
- Si vols una xarxa de seguretat i avisos, afegeix un monitor extern gratuït
  (UptimeRobot, cron-job.org) que demani
  `https://<servei>.onrender.com/api/health` cada 10 minuts i t'avisi si falla.
  Un monitor extern sí que pot despertar un servei que ja s'ha aturat.

## 7. Avisos automàtics

Hi ha dos avisos. El primer el fa el mateix servidor; el segon és una segona
opinió des de fora.

### Avís al mòbil des del servidor (recomanat)

El servidor envia un missatge curt a un webhook de xat quan les sessions deixen
de desar-se, quan una petició acaba amb error 500 o quan no es pot tocar a si
mateix. Amb Discord:

1. Al teu servidor de Discord: **Configuració del servidor → Integracions →
   Webhooks → Nou webhook**, tria el canal i copia l'URL.
2. A Render: **Environment → Add environment variable**, clau
   `LITSNOW_ALERT_WEBHOOK` i valor l'URL copiat.
3. Desa. Render redesplega sol i al cap d'un minut ja envia avisos.

També val un webhook de Slack (`https://hooks.slack.com/services/…`) o de
Google Chat: el missatge porta els dos camps que fan servir.

Missatges que arriben:

```
[<origen>] Sessions are not saved in supabase <ref>.supabase.co/litsnow_sessions: permission denied for table litsnow_sessions — run the GRANT in RENDER.md. Sign-ins will not survive a restart.
[<origen>] Sessions are saved again in supabase <ref>.supabase.co/litsnow_sessions.
[<origen>] A request failed with 500: <motiu>
[<origen>] The site cannot reach itself at https://<servei>.onrender.com/api/health, so it may fall asleep.
```

Un missatge idèntic no es repeteix fins passats 30 minuts
(`LITSNOW_ALERT_COOLDOWN_MS`). El retorn a la normalitat sempre arriba. Un
arrencament amb el magatzem bé no envia res.

### Monitor extern

`/api/health/store` respon **503** quan les sessions no es poden desar i 200
quan sí. `/api/health` es queda sempre a 200, perquè el health check de Render
no faci fallar un desplegament per culpa del magatzem.

Posa-hi un monitor gratuït (UptimeRobot, cron-job.org) cada 5 minuts, amb avís
per correu o mòbil:

- URL: `https://<servei>.onrender.com/api/health/store`
- Avís si el codi no és 2xx o si no respon.

Aquest monitor també és l'única cosa que pot despertar un servei que ja s'ha
aturat.

## 8. Partida en xarxa local (cooperatiu)

El botó de jugadors, durant una retransmissió, obre una sala i dona un codi de
cinc caràcters. Un mòbil o una tauleta de la mateixa xarxa obre l'enllaç
`https://litsnow-web.onrender.com/#coop=CODI` i rep la pantalla i el so
directament del navegador de l'amfitrió, sense compte de NVIDIA.

- El servidor només fa de pont del handshake a `/api/coop` (WebSocket, sales en
  memòria, tres convidats com a màxim). No cal cap variable nova.
- El vídeo i el mando van d'un navegador a l'altre per WebRTC. Es fan servir
  només candidats de la mateixa xarxa (`iceServers: []`), així que no depèn de
  cap servidor STUN extern.
- Un desplegament nou tanca les sales obertes: el handshake torna a començar.
- Límits per adreça IP: 3 sales obertes alhora, 8 connexions obertes, 10 intents
  d'entrada per minut i 40 per hora, i 120 missatges cada 10 segons per socket.
  També hi ha un topall global (600 entrades per minut i 1000 sockets) per si
  moltes adreces ho proven alhora.
- L'adreça surt de `CF-Connecting-IP` (Cloudflare) o de `True-Client-IP`
  (Render), que substitueixen el que envia el client. **No** es fa servir
  `X-Forwarded-For`: Render només hi afegeix, així que un client la pot falsificar.
  Sense cap d'aquests dos caps, es fa servir l'adreça del socket.
- Les sales també caduquen en 4 hores, i el total queda en 500 sales.
- Si el navegador convidat no resol els noms `.local` (mDNS) o és en una altra
  xarxa, la connexió directa falla. La pantalla del convidat ho diu.

## 9. Límit de peticions a `/api`

Cada adreça IP té un pressupost de peticions per minut. Quan el gasta, el
servidor respon `429` amb `Retry-After` i el client ha d'esperar. `Retry-After`
diu els segons que falten fins que la petició més antiga surt de la finestra, no
sempre la finestra sencera. Es compta abans de tocar el magatzem de sessions i
NVIDIA.

| Variable | Per defecte | Què limita |
| --- | --- | --- |
| `LITSNOW_API_RATE_LIMIT` | `120` | Totes les peticions a `/api` per minut i adreça. `0` ho atura tot. |
| `LITSNOW_API_AUTH_LIMIT` | `30` | Només `/api/auth/...` (iniciar i consultar el codi QR). |
| `LITSNOW_API_STREAM_LIMIT` | `10` | Només `/api/stream/...` (crear, recollir i aturar una sessió). |
| `LITSNOW_API_POLL_LIMIT` | `120` | Només `/api/stream/poll`. Té pressupost propi i no gasta el de la resta de `/api/stream/...`. |

- No cal configurar res: els valors per defecte ja funcionen a Render.
- Si el trànsit és més alt, puja `LITSNOW_API_RATE_LIMIT`. Si un usuari rep
  `429` massa sovint, primer mira si és un bucle del navegador.
- `/api/health` i `/api/health/store` no es compten mai, perquè el keep-alive
  i el monitor del host els consulten.
- Les peticions `OPTIONS` (preflight) no es compten.
- `/api/stream/poll` té el seu propi pressupost (120 per minut). El client el
  consulta cada dos segons mentre arrenca una sessió, així que no pot compartir
  el límit de 10 de crear, recollir o aturar.
- L'adreça surt de `CF-Connecting-IP` o `True-Client-IP`, no de
  `X-Forwarded-For`, que es pot falsificar.
- Els comptadors viuen en memòria: un desplegament els posa a zero.
