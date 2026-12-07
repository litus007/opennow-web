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

## 2. Crea el servei a Render

1. **New → Blueprint** i tria el repositori que acabes de pujar.
2. Render llegeix `render.yaml` i proposa el servei `litsnow-web` (pla free,
   regió Frankfurt, health check `/api/health`). Aplica'l.
3. `SESSION_SECRET` la genera Render una sola vegada i la manté entre desplegaments; no l'has de tocar (si la canvies, tothom queda desconnectat).

El pla free s'adorm al cap de 15 minuts sense visites i la primera petició
després triga uns 30-60 segons a respondre. Si vols que no s'adormi, canvia
`plan: free` per `plan: starter`.

## 3. Variables

| Variable | Valor |
| --- | --- |
| `NODE_ENV` | `production` (al blueprint) |
| `SESSION_SECRET` | generada per Render |
| `OPENNOW_ORIGIN` | opcional: si no hi és, s'usa `RENDER_EXTERNAL_URL` |
| `OPENNOW_DATA_DIR` | `/tmp/opennow-data` (memòria cau de catàleg i miniatures) |

Si canvia el nom del servei o hi poses domini propi, defineix `OPENNOW_ORIGIN`
amb l'origen públic exacte (`https://...`, sense barra final): la comprovació
d'origen del WebSocket és estricta.

## 4. Comprovacions

```bash
curl -s https://<servei>.onrender.com/api/health
```

Obre `https://<servei>.onrender.com`, inicia sessió amb el QR i mira que el
WebSocket de `/api/signaling` no es tanqui amb codi 4401 (sessió absent).
Rotar `SESSION_SECRET` desconnecta tothom a l'instant.
