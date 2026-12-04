# Conectar la IA al chat de Umbral (gratis)

El chat ya funciona en la página en **modo básico**. Para que responda como una IA de verdad hay que hacer dos cosas una sola vez:
crear una clave gratis de Gemini y poner el "intermediario" en Cloudflare (guarda la clave para que nadie la vea).

## 1. Clave gratis de Gemini

1. Entra a https://aistudio.google.com/apikey con tu cuenta de Google.
2. Presiona **Create API key** (Crear clave de API). Si te pide un proyecto, elige o crea uno cualquiera.
3. Copia la clave (empieza con `AIza…`). **No la compartas con nadie ni la pegues en GitHub.**

## 2. Intermediario en Cloudflare

1. Crea una cuenta gratis en https://dash.cloudflare.com/sign-up (no pide tarjeta).
2. En el menú de la izquierda: **Compute (Workers)** → **Workers & Pages** → **Create** → **Start with Hello World!**
3. Ponle de nombre `umbral-chat` y presiona **Deploy**.
4. Presiona **Edit code**. Borra todo lo que hay y pega el contenido completo del archivo `chat-worker/worker.js` de este repositorio. Presiona **Deploy**.
5. Vuelve al Worker → **Settings** → **Variables and Secrets** → **Add**:
   - Type: **Secret**
   - Name: `GEMINI_API_KEY`
   - Value: la clave de Gemini del paso 1
   - **Deploy**
6. Copia el enlace del Worker (algo como `https://umbral-chat.TU-USUARIO.workers.dev`). Ábrelo en el navegador: debe decir `"clave":true`.

## 3. Avisar el enlace

Pásale el enlace del Worker a Claude para que lo ponga en la página.
Si lo haces tú: en `public/index.html` busca `var CHAT_API='';` y pon el enlace entre las comillas.

## Notas

- El chat solo responde a quien tenga un código válido de `data/acceso.json`. Si borras a alguien, deja de poder usar la IA.
- Si se acaba el límite gratis de Gemini del día, el chat sigue funcionando en modo básico y avisa.
- Para usar otro modelo, agrega en Cloudflare una variable de texto `MODEL` (por ejemplo `gemini-2.5-flash`).

## Versión 2: asistente personal con búsqueda en la web

- El chat ahora puede **buscar en Google y leer páginas** (bajas, alineaciones, noticias, clima, partidos que no están en Umbral). Debajo de la respuesta salen las fuentes que usó.
- Tiene **memoria personal**: anota lo que le cuentas (casa, unidad, apuestas que hiciste) y lo guarda en tu navegador. Dile "olvida todo" para borrarla.
- Para activarla hay que **volver a pegar** `chat-worker/worker.js` en Cloudflare (Edit code → borrar todo → pegar → Deploy). La clave no cambia.
- Comprobar: abre el enlace del Worker; debe decir `"version":2`.
- Si el plan gratis de Google no deja buscar en ese momento, responde igual sin la web.

## Versión 3: casi sin límites

- **Búsqueda web propia:** el Worker busca en Google Noticias y Bing (gratis, sin clave) cuando Gemini lo pide. La búsqueda integrada de Google ya no entra en el plan gratis.
- **Varias claves de Gemini:** crea más claves en https://aistudio.google.com/apikey, cada una en un **proyecto nuevo** (Create API key → Create project). Guárdalas en Cloudflare como Secret con los nombres `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, `GEMINI_API_KEY_4`, `GEMINI_API_KEY_5`. Cuando una clave llega a su límite, el chat pasa sola a la siguiente.
- **Respaldo de Cloudflare:** Worker → Settings → Bindings → Add → **Workers AI**, nombre de variable `AI`. Si Google no responde, contesta la IA gratis de Cloudflare (sin web ni imágenes).
- Comprobar: el enlace del Worker debe decir `"version":4`, cuántas `claves` tiene y `"respaldo":true`.
