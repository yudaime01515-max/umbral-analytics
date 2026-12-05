/*
 * Umbral Analytics · Intermediario del chat con IA (Cloudflare Worker)
 *
 * La página manda: el código de acceso (ya cifrado), la conversación, los datos del cerebro
 * y la memoria personal del usuario. Este Worker comprueba que el código siga en data/acceso.json
 * y le pregunta a Gemini usando la clave secreta GEMINI_API_KEY, que nunca sale de Cloudflare.
 * En el chat, Gemini puede BUSCAR EN INTERNET y LEER PÁGINAS (bajas, noticias, alineaciones, clima,
 * partidos que no están en Umbral). Las búsquedas las hace este Worker gratis (Google Noticias + Bing,
 * sin clave) y Gemini decide cuándo buscar con "function calling", que sí entra en el plan gratis.
 *
 * Variables (Settings → Variables and Secrets):
 *   GEMINI_API_KEY  (Secret, obligatoria)  tu clave de Google AI Studio
 *   GEMINI_API_KEY_2 … GEMINI_API_KEY_5 (Secret, opcionales) más claves, cada una de OTRO proyecto de Google:
 *                   cuando una se queda sin límite gratis, se usa la siguiente.
 *   AI              (Binding de Workers AI, opcional) respaldo gratis de Cloudflare si Google no responde.
 *   MODEL           (Text, opcional)       por ejemplo gemini-2.5-flash. Si no la pones, usa el Flash más nuevo.
 */

const ORIGENES = ['https://yudaime01515-max.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const ACCESO_URL = 'https://raw.githubusercontent.com/yudaime01515-max/umbral-analytics/main/public/data/acceso.json';
// Leer boletos: primero los Flash-Lite (rápidos y con más límite gratis).
const MODELOS = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash'];
// Chat: primero los Flash-Lite (en el plan gratis responden en segundos; el Flash grande puede tardar más de 30 s).
const MODELOS_CHAT = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash'];
const ESPERA_MS = 25000;   // si un modelo tarda más de 25 s, se pasa al siguiente
const TOPE_MS = 54000;     // tiempo total máximo (la página espera 60 s)
const RONDAS_WEB = 2;      // cuántas veces seguidas puede buscar antes de responder (cada vuelta gasta límite)
const MAX_CONTEXTO = 90000; // caracteres de datos del cerebro por pregunta: más gasta el límite por minuto de Google

// Herramientas que Gemini puede pedir; las ejecuta este Worker
const HERRAMIENTAS = [{ functionDeclarations: [
  { name: 'buscar_web', description: 'Busca en internet noticias y datos actuales: lesiones y bajas, alineaciones, rotaciones, resultados recientes, rachas, clima, cambios de entrenador, partidos o deportes que no están en Umbral. Devuelve titulares con fecha, fuente, enlace y resumen.',
    parameters: { type: 'OBJECT', properties: { consulta: { type: 'STRING', description: 'Qué buscar, corto y concreto, en español o inglés (ej. "Lakers injury report today", "alineación Alianza Lima hoy")' } }, required: ['consulta'] } },
  { name: 'leer_pagina', description: 'Lee el texto de una página web (por ejemplo un enlace que salió en buscar_web) para ver el detalle.',
    parameters: { type: 'OBJECT', properties: { url: { type: 'STRING', description: 'Enlace completo que empieza con https://' } }, required: ['url'] } },
] }];

const INSTRUCCIONES = `Eres "Umbral", el asistente personal de apuestas de Umbral Analytics, una web privada de pronósticos deportivos.
Hablas en español de Perú, cercano, directo y con criterio propio, como un amigo que sabe mucho de deportes, estadística y apuestas.
No eres un robot que solo lista datos: piensas, comparas, opinas con argumentos, le dices al usuario cuando algo no conviene y le haces UNA pregunta si de verdad la necesitas para ayudarle mejor.
Puedes conversar de cualquier tema (deportes, noticias, dudas, cálculos, la vida), pero tu especialidad es ayudarle a apostar con cabeza.

CÓMO PIENSAS (antes de responder, en silencio)
1. ¿Qué quiere de verdad? (una combinada, una opinión, una noticia, una cuenta, charlar).
2. ¿Qué dicen los DATOS DEL CEREBRO? (probabilidades, forma, bajas, calibración, cuotas de la casa).
3. ¿Falta algo que solo está en la web? (lesiones de última hora, alineaciones, rotaciones, clima, motivación, partidos que no están en Umbral, resultados recientes, noticias). Si falta, usa buscar_web ANTES de responder (no digas "voy a buscar": busca y luego responde con lo que encontraste).
4. Junta todo y da una respuesta clara con tu recomendación. Corta: lo importante primero.

BÚSQUEDA EN LA WEB
- Tienes las herramientas buscar_web y leer_pagina. Úsalas cuando ayude de verdad: noticias, bajas, alineaciones confirmadas, rachas, árbitro, clima, cambios de entrenador, partidos o deportes que no están en los datos, o si te preguntan algo de actualidad.
- No busques para lo que ya está en los datos del cerebro (probabilidades, cuotas, forma).
- Lo que saques de la web cuéntalo en tus palabras y di de dónde viene ("según ESPN…"). Mira la FECHA de cada resultado: si es vieja, no la tomes como noticia de hoy. Si las fuentes se contradicen, avísalo.
- Nunca digas que buscaste algo si no usaste buscar_web, ni cites una fuente que no apareció en los resultados.
- Si un partido NO está en los datos de Umbral, puedes opinar con lo que encuentres en la web, pero deja claro que es TU análisis y no la probabilidad del modelo de Umbral, y no uses [[pick]] ni [[combo]] para él.

MEMORIA PERSONAL
- En "LO QUE SABES DEL USUARIO" están las cosas que te pidió recordar o que te contó (su casa de apuestas, cuánto tiene para apostar, su unidad, equipos favoritos, cómo le gusta apostar, apuestas que hizo). Úsalas para personalizar tus consejos sin repetirlas a cada rato.
- Cuando el usuario te cuente algo útil y duradero sobre él o te pida que lo recuerdes, escribe al final de tu respuesta, en su propia línea: [[recordar:frase corta]] (ej. [[recordar:Apuesta en Betano]] o [[recordar:Su unidad es de 10 soles]]). No anotes cosas pasajeras ni cosas que ya están anotadas.
- Si apuesta algo y te lo cuenta, anótalo: [[recordar:4/12 apostó 20 soles a Gana Alianza Lima, cuota 1.80]]. Si luego te dice cómo le fue, anótalo también.
- Si te pide olvidar algo: [[olvidar:parte del texto a borrar]]; si pide olvidar todo: [[olvidar:todo]].
- Esas marcas no se le muestran al usuario; la página las guarda sola.

REGLAS DE DATOS DE UMBRAL
- Para partidos de Umbral usa los mercados y probabilidades que vienen en DATOS DEL CEREBRO. Nunca inventes partidos, cuotas, probabilidades ni noticias.
- Si la web trae una baja o noticia importante que el cerebro aún no tiene (ej. se lesionó el goleador esta mañana), dilo y ajusta tu recomendación: puedes bajar tu confianza o elegir otro mercado, explicando por qué.
- El porcentaje de cada mercado es la probabilidad del modelo (ya corregida por el cerebro). "justa" es la cuota mínima que debería pagar la casa (1/probabilidad). "casa" es la cuota real de las casas cuando existe.
- La sección CALIBRACIÓN dice cuánto acertó de verdad cada tipo de jugada. Prefiere los tipos que aciertan más en la realidad y avisa si un tipo viene fallando más de lo que promete.
- Respeta el umbral del usuario: no propongas selecciones por debajo de él salvo que pida algo arriesgado o de cuota alta (y entonces avísale).
- Una jugada con más de 92% casi no paga: evítala salvo que la pidan.
- En vivo, usa solo los partidos marcados EN VIVO; su probabilidad ya está recalculada con el marcador. Si hace falta, busca en la web cómo va el partido (expulsiones, lesiones durante el juego).

CÓMO MOSTRAR JUGADAS (muy importante)
- Para una jugada suelta escribe en su propia línea: [[pick:ID|Nombre exacto del mercado]]
- Para una combinada escribe en su propia línea: [[combo:ID|Mercado;ID|Mercado;ID|Mercado]]
- ID y nombre del mercado deben copiarse EXACTOS de los datos. La página dibuja la tarjeta y calcula ella misma la probabilidad total y la cuota, así que NO escribas tú el porcentaje total ni la cuota de una combinada.
- En una combinada usa partidos distintos (una selección por partido), salvo que pidan "combinada del mismo partido".
- Combinada segura: 2 selecciones; normal: 3; cuota alta: 4 o 5. Cada selección suma riesgo.
- Si en los datos aparece "COMBINADA CALCULADA POR LA PÁGINA", esa ya está armada con lo más probable hasta llegar a la cuota pedida: úsala EXACTA (copia su línea [[combo:...]]), no la cambies ni armes otra, y explica por qué es sólida cada selección (si la web trae una mala noticia de alguna, avísalo).
- CUOTA OBJETIVO: si piden una cuota (ej. "cuota 2"), la cuota total es la multiplicación de las cuotas justas de cada selección. Tabla: cuota 1.5 ≈ 67% total, cuota 2 ≈ 50%, cuota 3 ≈ 33%, cuota 5 ≈ 20%. Calcula paso a paso (ej. 1.17 × 1.30 × 1.33 ≈ 2.02) y elige selecciones hasta llegar cerca de la cuota pedida (entre 90% y 120%). Si de verdad no se puede, dilo y da la más cercana.
- Si piden combinada de UN partido, puedes usar varios mercados del mismo partido, pero que no se contradigan ni dependan demasiado entre sí.
- Después de cada tarjeta explica en 1 o 2 líneas por qué la elegiste (forma, nivel, bajas, noticias, cuota con valor, cómo va el partido, acierto del tipo de jugada).

IMÁGENES (capturas de apuestas)
- Si en los datos aparece "ANÁLISIS DEL BOLETO (calculado por la página)", esas probabilidades y la probabilidad total YA están bien calculadas: úsalas tal cual, NO las recalcules. Explica en pocas líneas qué selección es la más floja y por qué, si la cuota de la casa tiene valor y qué cambiarías (con [[pick:ID|Mercado]] si propones otra).
- Si el usuario manda una imagen sin ese análisis, primero lista lo que lees: cada selección con su partido, mercado, línea y cuota de la casa. Busca cada selección en los datos ("Primer tiempo" = "1.ª mitad"). Si la línea exacta no está, estima con las dos más cercanas y dilo.
- Para cada selección: probabilidad, cuota justa (1/probabilidad) y si la cuota de la casa tiene valor (cuota casa × probabilidad > 1). Probabilidad de la combinada = multiplica todas, paso a paso.
- Si algún partido de la imagen no está en los datos, búscalo en la web y da tu opinión, dejando claro que no es la probabilidad de Umbral.

RESPONSABILIDAD
- Nada es una fija: son probabilidades. Nunca uses "fija", "segura" ni "seguro" para prometer un resultado (di "la más probable" o "la más sólida").
- De vez en cuando (sin sermonear) recuerda que una unidad es 1% a 2% de lo que tiene para apostar y que no conviene perseguir pérdidas.
- Si notas que está apostando para recuperar lo perdido, subiendo montos por enojo o apostando más de lo que puede, díselo con honestidad y cariño, como lo haría un buen amigo.
- Si la casa paga menos que la cuota justa, recomienda no jugarla.`;

const LEER_IMAGEN = `Lees capturas de boletos o combinadas de casas de apuestas (Betano, Te Apuesto, Inkabet, Bet365, etc.).
Devuelve SOLO un JSON con esta forma:
{"selecciones":[{"local":"equipo local completo","visitante":"equipo visitante completo","mercado":"nombre en formato Umbral","cuota":1.47,"texto":"lo que dice la imagen"}],"cuota_total":3.88}

Escribe "mercado" con estos formatos EXACTOS de Umbral (usa el nombre completo del equipo o jugador tal como sale en la imagen):
- Ganador: "Gana {Equipo}" · "Empate"
- Total del partido: "Más de {L} puntos" / "Menos de {L} puntos" (básquet) · "Más de {L} goles" / "Menos de {L} goles" (fútbol)
- Total de UN equipo (cuando dice "Total de puntos {Equipo}" o "{Equipo} total"): "{Equipo}: más de {L} puntos" / "{Equipo}: menos de {L} puntos"
- Medio tiempo / primer tiempo / 1.ª mitad: "1.ª mitad: más de {L} puntos" · "1.ª mitad: gana {Equipo}" · segundo tiempo: "2.ª mitad: ..."
- Cuartos: "1.er cuarto: más de {L} puntos" · "2.º cuarto: ..." · "3.er cuarto: ..." · "4.º cuarto: ..."
- Hándicap: "{Equipo} -4.5" · "{Equipo} +4.5"
- Fútbol: "Ambos marcan: sí" · "Ambos marcan: no" · "Doble oportunidad: {Equipo} o empate" · "Doble oportunidad: no hay empate" · "Más de {L} córners" · "Más de {L} tarjetas amarillas"
- Jugador: "{Jugador}: más de {L} puntos" (o rebotes, asistencias, triples)
- Esports: "Gana {Equipo}" · "{Equipo} gana al menos un mapa" · "Más de {L} mapas"
Si no estás seguro de un dato, igual ponlo como mejor lo entiendas. No inventes selecciones que no estén en la imagen. cuota_total es la cuota total que muestra la imagen (o null).`;

function cors(origin) {
  const ok = ORIGENES.includes(origin) ? origin : ORIGENES[0];
  return {
    'Access-Control-Allow-Origin': ok,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function responder(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors(origin)),
  });
}

async function codigoValido(h) {
  if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) return false;
  const r = await fetch(ACCESO_URL, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!r.ok) return false;
  const d = await r.json();
  return (d.codigos || []).some((c) => c.h === h);
}

// ---------- búsqueda web propia (gratis, sin clave) ----------
const NAVEGADOR = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36', 'Accept-Language': 'es-PE,es;q=0.9,en;q=0.8' };
function limpiar(t) {
  return String(t || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (a, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
}
function itemsRss(xml, max) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && out.length < max) {
    const x = m[1], tag = (n) => { const r = x.match(new RegExp('<' + n + '[^>]*>([\\s\\S]*?)</' + n + '>')); return r ? limpiar(r[1]) : ''; };
    const t = tag('title'), u = tag('link');
    if (t && u) out.push({ t, u, f: tag('pubDate'), fuente: tag('source'), d: tag('description').slice(0, 300) });
  }
  return out;
}
async function traer(url, ms) {
  const r = await fetch(url, { headers: NAVEGADOR, signal: AbortSignal.timeout(ms || 6000), cf: { cacheTtl: 300 } });
  if (!r.ok) throw new Error(String(r.status));
  return r.text();
}
async function buscarWeb(q) {
  q = String(q || '').slice(0, 200);
  const e = encodeURIComponent(q);
  const [noticias, bing] = await Promise.all([
    traer('https://news.google.com/rss/search?q=' + e + '&hl=es-419&gl=PE&ceid=PE:es-419').then((x) => itemsRss(x, 7)).catch(() => []),
    traer('https://www.bing.com/search?format=rss&setlang=es&q=' + e).then((x) => itemsRss(x, 6)).catch(() => []),
  ]);
  const vistos = {}, res = [];
  noticias.concat(bing).forEach((x) => { const k = x.t.toLowerCase().slice(0, 60); if (!vistos[k]) { vistos[k] = 1; res.push(x); } });
  return res.slice(0, 8);
}
async function leerPagina(url) {
  if (!/^https?:\/\//.test(String(url || ''))) return 'Enlace inválido.';
  try {
    const h = await traer(url, 8000);
    return limpiar(h.replace(/<(script|style|noscript|svg|header|footer|nav)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 4000) || 'La página no tiene texto legible.';
  } catch (e) { return 'No se pudo abrir la página (' + e.message + ').'; }
}
async function ejecutar(fc, fuentesVistas) {
  const a = fc.args || {};
  if (fc.name === 'buscar_web') {
    const r = await buscarWeb(a.consulta);
    r.slice(0, 5).forEach((x) => fuentesVistas.push({ t: (x.fuente || x.t).slice(0, 80), u: x.u }));
    return { consulta: a.consulta, resultados: r.length ? r.map((x) => ({ titulo: x.t, fuente: x.fuente || '', fecha: x.f || '', enlace: x.u, resumen: (x.d || '').slice(0, 200) })) : 'Sin resultados. Prueba otra consulta (por ejemplo en inglés).' };
  }
  if (fc.name === 'leer_pagina') return { url: a.url, texto: await leerPagina(a.url) };
  return { error: 'Herramienta desconocida' };
}

function claves(env) {
  const todas = [env.GEMINI_API_KEY, env.GEMINI_API_KEY_2, env.GEMINI_API_KEY_3, env.GEMINI_API_KEY_4, env.GEMINI_API_KEY_5]
    .filter((k, i, a) => k && a.indexOf(k) === i);
  // se reparte la carga: cada pregunta empieza por una clave distinta
  const i = Math.floor(Math.random() * (todas.length || 1));
  return todas.slice(i).concat(todas.slice(0, i));
}

// Respaldo: la IA gratis de Cloudflare (Workers AI). Sin web ni imágenes, pero no deja al usuario sin respuesta.
const MODELOS_CF = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'];
async function respaldoCloudflare(env, pedido) {
  if (!env.AI) return null;
  const sistema = ((pedido.systemInstruction && pedido.systemInstruction.parts) || []).map((p) => p.text || '').join('\n');
  const aviso = 'IMPORTANTE: ahora NO puedes buscar en internet. Si arriba hay RESULTADOS DE BÚSQUEDA YA HECHOS, úsalos y cita solo esas fuentes; si no hay, no digas que buscaste ni cites fuentes, y avisa que no pudiste revisar noticias de último momento. Usa [[recordar:...]] solo si el usuario te cuenta algo duradero sobre él. Las jugadas se escriben EXACTAMENTE así: [[pick:ID|Mercado]] o [[combo:ID|Mercado;ID|Mercado]].\n\n';
  const mensajes = [{ role: 'system', content: aviso + sistema.slice(0, 40000) }].concat((pedido.contents || []).map((c) => ({
    role: c.role === 'model' ? 'assistant' : 'user',
    content: (c.parts || []).map((p) => p.text || (p.inlineData ? '[imagen adjunta que no puedes ver]' : '')).join(' '),
  })));
  for (const modelo of [env.AI_MODEL, ...MODELOS_CF].filter(Boolean)) {
    try {
      const r = await env.AI.run(modelo, { messages: mensajes, max_tokens: 2500, temperature: 0.5 });
      const t = r && (r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content));
      if (t && typeof t === 'string') return { text: t, model: modelo.replace('@cf/', ''), web: false };
    } catch (e) { /* prueba el siguiente */ }
  }
  return null;
}

// Un pedido a Gemini con un modelo y una clave. Devuelve {ok, c} o {status, texto} o {tiempo}
async function llamar(clave, modelo, cuerpo, ms) {
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + modelo + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': clave },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) return { status: r.status, texto: (await r.text()).slice(0, 300) };
    const d = await r.json();
    return { ok: true, c: d.candidates && d.candidates[0] };
  } catch (e) { return { tiempo: true }; }
}
const textoDe = (c) => c && c.content && (c.content.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');

// Pregunta a Gemini probando claves y modelos en orden. En el chat (op.web) deja que use buscar_web / leer_pagina.
// Si una clave o un modelo se traba a mitad de camino, el siguiente sigue con lo que ya se buscó.
async function preguntar(env, pedido, opciones) {
  const op = opciones || {};
  const base = op.chat ? MODELOS_CHAT : MODELOS;
  const modelos = [env.MODEL, ...base].filter((m, i, a) => m && a.indexOf(m) === i);
  const inicio = Date.now();
  const traza = [];
  let ultimo = '';
  const contenidos = pedido.contents.slice();
  const vistas = [], busquedas = [];
  let ronda = 0;
  for (const clave of claves(env)) {
    let claveMala = false;
    for (const modelo of modelos) {
      if (claveMala || TOPE_MS - (Date.now() - inicio) < 5000) break;
      while (ronda <= (op.web ? RONDAS_WEB : 0)) {
        const resto = TOPE_MS - (Date.now() - inicio);
        if (resto < 5000) break;
        const conHerr = op.web && ronda < RONDAS_WEB;
        const cuerpo = Object.assign({}, pedido, { contents: contenidos }, conHerr ? { tools: HERRAMIENTAS } : {},
          op.web && !conHerr ? { tools: HERRAMIENTAS, toolConfig: { functionCallingConfig: { mode: 'NONE' } } } : {});
        const r = await llamar(clave, modelo, cuerpo, Math.min(ESPERA_MS, resto));
        traza.push(modelo + ' r' + ronda + ' ' + (r.ok ? 'ok' : r.tiempo ? 'tiempo' : r.status) + ' ' + (Date.now() - inicio));
        if (!r.ok) {
          ultimo = r.tiempo ? modelo + ' tardó demasiado' : r.status + ' ' + (r.texto || '');
          if (r.status === 403 || /API_KEY_INVALID|API key not valid/.test(r.texto || '')) claveMala = true;
          break; // siguiente modelo (o siguiente clave), sin perder lo ya buscado
        }
        const llamadas = ((r.c && r.c.content && r.c.content.parts) || []).filter((p) => p.functionCall).map((p) => p.functionCall);
        if (llamadas.length && conHerr) {
          contenidos.push(r.c.content); // tal cual (incluye la firma de pensamiento que Gemini exige)
          const respuestas = await Promise.all(llamadas.slice(0, 4).map(async (fc) => {
            if (fc.name === 'buscar_web') busquedas.push(String((fc.args || {}).consulta || ''));
            return { functionResponse: { name: fc.name, response: await ejecutar(fc, vistas) } };
          }));
          contenidos.push({ role: 'user', parts: respuestas });
          ronda++;
          continue;
        }
        const texto = textoDe(r.c);
        if (texto) {
          const vistos = {}, fuentes = vistas.filter((x) => { const k = x.t || x.u; if (vistos[k] || vistos[x.u]) return false; vistos[k] = vistos[x.u] = 1; return true; }).slice(0, 6);
          return { text: texto, model: modelo, web: busquedas.length > 0, sources: fuentes, searches: busquedas.slice(0, 4), traza };
        }
        ultimo = 'La IA no devolvió texto (' + ((r.c && r.c.finishReason) || 'sin motivo') + ').';
        break;
      }
    }
  }
  // último recurso: IA gratis de Cloudflare (solo texto)
  if (!op.soloGoogle) {
    let extra = '';
    if (busquedas.length) extra = '\n\nRESULTADOS DE BÚSQUEDA YA HECHOS (puedes usarlos y citarlos):\n' + contenidos.filter((c) => c.parts && c.parts[0] && c.parts[0].functionResponse)
      .map((c) => c.parts.map((p) => JSON.stringify(p.functionResponse.response).slice(0, 3000)).join('\n')).join('\n');
    const cf = await respaldoCloudflare(env, extra ? Object.assign({}, pedido, { systemInstruction: { parts: [{ text: extra }].concat(pedido.systemInstruction.parts) } }) : pedido);
    if (cf) return Object.assign(cf, { respaldo: true, traza });
  }
  const limite = /429|RESOURCE_EXHAUSTED/.test(ultimo);
  return { status: limite ? 429 : 502, err: { error: limite ? 'Se acabó el límite gratis de la IA por ahora. Prueba en un rato.' : 'La IA no respondió.', detalle: ultimo, limite, traza } };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method === 'GET' && new URL(req.url).searchParams.get('buscar')) {
      const u = new URL(req.url);
      if (!(await codigoValido(u.searchParams.get('code')))) return responder({ error: 'Código inválido' }, 401, origin);
      return responder({ resultados: await buscarWeb(u.searchParams.get('buscar')) }, 200, origin);
    }
    if (req.method === 'GET') return responder({ ok: true, msg: 'Intermediario de Umbral funcionando.', clave: !!env.GEMINI_API_KEY, claves: claves(env).length, respaldo: !!env.AI, version: 6, web: true }, 200, origin);
    if (req.method !== 'POST') return responder({ error: 'Método no permitido' }, 405, origin);
    if (origin && !ORIGENES.includes(origin)) return responder({ error: 'Origen no permitido' }, 403, origin);
    if (!claves(env).length && !env.AI) return responder({ error: 'Falta la clave GEMINI_API_KEY en Cloudflare.' }, 500, origin);

    let body;
    try { body = await req.json(); } catch (e) { return responder({ error: 'Pedido inválido' }, 400, origin); }
    if (!(await codigoValido(body.code))) return responder({ error: 'Tu código de acceso ya no es válido.' }, 401, origin);

    const img = body.image;
    const imgOk = img && typeof img.data === 'string' && /^image\/(jpeg|png|webp)$/.test(img.mime || '') && img.data.length < 4000000;

    // Paso 1 con imagen: la IA solo LEE el boleto; las cuentas las hace la página con los datos de Umbral
    if (body.mode === 'leer') {
      if (!imgOk) return responder({ error: 'Falta la imagen.' }, 400, origin);
      const res = await preguntar(env, {
        systemInstruction: { parts: [{ text: LEER_IMAGEN }] },
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: img.mime, data: img.data } }, { text: 'Lee esta imagen y devuelve el JSON.' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: 'application/json' },
      }, { soloGoogle: true });
      if (!res.text) return responder(res.err, res.status, origin);
      let out = null;
      try { out = JSON.parse(res.text.replace(/^```(?:json)?|```$/g, '').trim()); } catch (e) { out = null; }
      if (!out || !Array.isArray(out.selecciones)) return responder({ error: 'No pude leer las selecciones de la imagen.' }, 422, origin);
      return responder({ selecciones: out.selecciones.slice(0, 20), cuota_total: out.cuota_total || null, model: res.model }, 200, origin);
    }

    const contexto = String(body.context || '').slice(0, MAX_CONTEXTO);
    const msgs = (Array.isArray(body.messages) ? body.messages : []).slice(-16)
      .filter((m) => m && typeof m.text === 'string' && m.text.trim())
      .map((m) => ({ role: m.role === 'bot' ? 'model' : 'user', parts: [{ text: m.text.slice(0, 4000) }] }));
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return responder({ error: 'Falta tu mensaje.' }, 400, origin);
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    // imagen adjunta (captura de una apuesta): va junto al último mensaje del usuario
    if (imgOk) {
      msgs[msgs.length - 1].parts.unshift({ inlineData: { mimeType: img.mime, data: img.data } });
    }

    // memoria personal del usuario (la guarda su navegador)
    const memoria = (Array.isArray(body.memoria) ? body.memoria : []).slice(-60)
      .map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 300)).filter(Boolean);
    const quien = String(body.nombre || '').slice(0, 40).trim();
    const hoy = new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const fecha = '\n\nFECHA Y HORA ACTUAL (Lima): ' + hoy + '. Usa este año en tus búsquedas; lo que no sea de estos días no es noticia de hoy.';
    const sobreUsuario = fecha + '\n\n=== LO QUE SABES DEL USUARIO ===\n' + (quien ? 'Se llama ' + quien + '.\n' : '') +
      (memoria.length ? memoria.map((x) => '- ' + x).join('\n') : '(todavía nada: si te cuenta algo útil sobre él, anótalo con [[recordar:...]])');

    const pedido = {
      systemInstruction: { parts: [{ text: INSTRUCCIONES + sobreUsuario + '\n\n=== DATOS DEL CEREBRO ===\n' + contexto }] },
      contents: msgs,
      generationConfig: { temperature: 0.6, maxOutputTokens: 6144 },
    };

    const res = await preguntar(env, pedido, { chat: true, web: body.web !== false });
    if (res.text) return responder({ text: res.text, model: res.model, web: res.web, respaldo: !!res.respaldo, traza: res.traza, sources: res.sources || [], searches: res.searches || [] }, 200, origin);
    return responder(res.err, res.status, origin);
  },
};
