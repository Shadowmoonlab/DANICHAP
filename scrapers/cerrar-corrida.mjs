// cerrar-corrida.mjs — Paso "Registrar falla" del workflow: corre solo si el trabajo de un robot terminó mal (se cayó, lo
// cortó el tiempo, GitHub lo canceló). Si el robot no llegó a registrar el resultado, su corrida queda ok=false con un error
// legible (antes quedaba ok=null, sin error: el panel no mostraba nada y no se sabía qué pasó). Uso: node cerrar-corrida.mjs <slug>
const slug = process.argv[2];
const { SUPABASE_URL, SUPABASE_SERVICE_KEY: KEY } = process.env;
if (!slug || !SUPABASE_URL || !KEY) {
  console.error('Uso: node scrapers/cerrar-corrida.mjs <distribuidor> (con SUPABASE_URL y SUPABASE_SERVICE_KEY)');
  process.exit(1);
}
// Lo de este trabajo: desde que arrancó (INICIO_TRABAJO, lo anota el primer paso del workflow) o, sin ese dato, los últimos 10 min
const desde = new Date(Date.parse(process.env.INICIO_TRABAJO ?? '') - 60_000 || Date.now() - 10 * 60_000).toISOString();
const ERROR = 'El trabajo de GitHub terminó mal y el robot no llegó a registrar el resultado (se cayó, se cortó por tiempo o lo cancelaron). '
  + 'Ver el log de la corrida en GitHub Actions. Queda para el reintento.';

const api = (ruta, { method = 'GET', body, prefer } = {}) => fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${ruta}`, {
  method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
}).then(async r => { if (!r.ok) throw new Error(`${ruta.split('?')[0]} HTTP ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null; });

const ahora = new Date();
const d = encodeURIComponent(slug);
// Es la última red: 3 intentos (la base puede no contestar un momento)
for (let intento = 1; ; intento++) {
  try {
    // Primero se mira qué registró el robot en este trabajo. Si registró OK, no se toca nada: el trabajo pudo fallar por
    // otra cosa (el resumen de cuenta, el tope del trabajo) y esa corrida es buena (02/12: Fal quedaba con una fila fallida
    // de más al lado de su OK).
    const recientes = await api(`scraper_runs?select=id,ok&distribuidor=eq.${d}&inicio=gte.${desde}`);
    if (recientes?.some(r => r.ok === true)) {
      console.log(`[${slug}] el robot ya registró OK: no se toca nada`);
    } else if (recientes?.some(r => r.ok == null)) {
      // Solo las filas abiertas (ok sin dato) de este trabajo
      await api(`scraper_runs?distribuidor=eq.${d}&ok=is.null&fin=is.null&inicio=gte.${desde}`,
        { method: 'PATCH', body: { ok: false, fin: ahora.toISOString(), error: ERROR }, prefer: 'return=minimal' });
      console.log(`[${slug}] corrida sin resultado cerrada como fallida`);
    } else {
      if (!recientes?.length) {
        // El robot ni llegó a abrir su corrida (se cayó al arrancar): sin esta fila el panel no mostraría nada
        await api('scraper_runs', { method: 'POST', body: { distribuidor: slug, inicio: ahora.toISOString(), fin: ahora.toISOString(), ok: false, error: ERROR },
          prefer: 'return=minimal' });
        console.log(`[${slug}] el robot no registró ninguna corrida: queda una fallida`);
      } else {
        console.log(`[${slug}] el robot ya había registrado su resultado`);
      }
    }
    break;
  } catch (err) {
    console.error(`[${slug}] no pude registrar la falla en scraper_runs (intento ${intento}): ${err.message}`);
    if (intento >= 3) process.exit(1);
    await new Promise(ok => setTimeout(ok, 3000));
  }
}
