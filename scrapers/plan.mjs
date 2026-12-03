// plan.mjs — Imprime la lista de trabajos para la matriz del workflow (lista=[...] en GITHUB_OUTPUT):
// [{ slug, archivo, robot: true/false (robot de precios), resumen: 'resumen-…' o '' (resumen de cuenta, mismo trabajo) }].
// MODO (lo pone el workflow):
//   completa    botón "Run workflow": todos los robots y los resúmenes.
//   programada  06:05 (la dispara Supabase, docs/gestion-v21.sql): todos menos los que cargaron bien en las últimas
//               3 horas (si el cron de GitHub de ayer llegó tarde de madrugada, no se repite).
//   reintento   12:05 y 18:05 (Supabase): solo los que no terminaron bien hoy (sitio caído a la mañana, etc.).
//   respaldo    el cron de GitHub (puede llegar horas tarde): lo mismo que reintento; si Supabase ya disparó, no hay nada.
// (SOLO_PENDIENTES=true sin MODO = reintento, como antes.)
// Los que fallaron por clave mal o cuenta bloqueada NO se reintentan en el día (cada intento es un login fallido más).
// El resumen de cuenta corre una vez por día: si ya hay uno de hoy no se repite (salvo en "completa").
// También cierra las corridas que quedaron abiertas (trabajo cancelado o cortado por tiempo en GitHub).
import fs from 'node:fs';
import { DISTRIBUIDORES } from './distribuidores.mjs';

const MODOS = ['completa', 'programada', 'reintento', 'respaldo'];
const modo = MODOS.includes(process.env.MODO) ? process.env.MODO : (process.env.SOLO_PENDIENTES === 'true' ? 'reintento' : 'completa');
const soloPendientes = modo === 'reintento' || modo === 'respaldo';
const RECIENTE_HORAS = 3;
const LIMITE_CORRIDA_S = 285;
const ahora = process.env.PLAN_AHORA ? Date.parse(process.env.PLAN_AHORA) : Date.now();   // PLAN_AHORA: solo para los tests
const haceHoras = h => new Date(ahora - h * 3600_000).toISOString();
// Desde las 00:00 de hoy en Argentina (UTC-3): la corrida de ayer a la tarde no cuenta como "ya cargó hoy"
const hoy = `${new Date(ahora - 3 * 3600_000).toISOString().slice(0, 10)}T03:00:00.000Z`;

let activos = DISTRIBUIDORES.filter(d => d.activo && fs.existsSync(new URL(`./${d.archivo}.mjs`, import.meta.url)));
const conResumen = activos.filter(d => d.resumen && fs.existsSync(new URL(`./${d.resumen}.mjs`, import.meta.url)));

const { SUPABASE_URL, SUPABASE_SERVICE_KEY: KEY } = process.env;
const api = (ruta, opciones = {}) => fetch(`${SUPABASE_URL}/rest/v1/${ruta}`, {
  ...opciones, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
  signal: AbortSignal.timeout(20_000),
});
const leer = async ruta => {
  for (let i = 1; i <= 2; i++) {   // la base puede tardar un momento: un segundo intento antes de decidir a ciegas
    const res = await api(ruta).catch(() => null);
    if (res?.ok) return res.json();
    if (i === 1) await new Promise(ok => setTimeout(ok, 3000));
    else console.warn(`No pude leer ${ruta.split('?')[0]} (HTTP ${res?.status ?? 'sin respuesta'})`);
  }
  return null;
};

if (SUPABASE_URL && KEY) {
  // Ningún robot dura más de 5 minutos (ROBOT_TIEMPO_MAX_S): una corrida abierta hace más de una hora quedó cortada
  const r = await api(`scraper_runs?fin=is.null&inicio=lt.${haceHoras(1)}`, { method: 'PATCH',
    body: JSON.stringify({ ok: false, fin: new Date(ahora).toISOString(), error: 'Corrida cortada (cancelada o sin terminar a tiempo): el robot no llegó a registrar el resultado' }) })
    .catch(err => ({ ok: false, status: err.message }));
  if (!r.ok) console.warn(`No pude cerrar las corridas abiertas viejas (HTTP ${r.status})`);
}

const corridas = SUPABASE_URL && KEY ? await leer(`scraper_runs?select=distribuidor,ok,error,fin&fin=gte.${hoy}&order=inicio.desc`) : null;

// Cuentas con la clave rechazada (o bloqueadas) hoy: ni el reintento ni una corrida manual vuelven a probar
// (cada intento fallido acerca el bloqueo de la cuenta). Corrida manual con "forzar": se prueban igual
// (para después de cargar una clave nueva en Secrets)
let bloqueados = new Set();
if (corridas && process.env.FORZAR !== 'true') {
  const ultima = new Map();
  for (const r of corridas) if (!ultima.has(r.distribuidor)) ultima.set(r.distribuidor, r);
  bloqueados = new Set([...ultima.values()].filter(r => !r.ok && /^Login rechazado/.test(r.error ?? '')).map(r => r.distribuidor));
  if (soloPendientes) {
    for (const r of corridas) if (!r.ok && /^Login rechazado|HTTP (401|403|429)\b/.test(r.error ?? '')) bloqueados.add(r.distribuidor);
  }
  if (bloqueados.size) console.log(`Sin intentar hoy (clave rechazada o cuenta desactivada): ${[...bloqueados].join(', ')}`);
}
activos = activos.filter(d => !bloqueados.has(d.slug));

if (soloPendientes) {
  if (corridas) {
    const listos = new Set(corridas.filter(r => r.ok).map(r => r.distribuidor));
    activos = activos.filter(d => !listos.has(d.slug));
  } else {
    // Sin saber quién ya cargó, no se corre nada: repetir todos (PR son miles de pedidos) es peor que esperar al próximo
    console.warn('Sin poder leer scraper_runs: no corre ninguno en este reintento');
    activos = [];
  }
} else if (modo === 'programada' && corridas) {
  const recientes = new Set(corridas.filter(r => r.ok && r.fin >= haceHoras(RECIENTE_HORAS)).map(r => r.distribuidor));
  if (recientes.size) console.log(`Ya cargaron bien en las últimas ${RECIENTE_HORAS} h (no se repiten): ${[...recientes].join(', ')}`);
  activos = activos.filter(d => !recientes.has(d.slug));
}

// Resúmenes de cuenta: una vez por día (en "completa", siempre). Sin poder leer, solo la corrida programada los intenta.
let resumenes = new Set();
if (modo === 'completa') resumenes = new Set(conResumen.map(d => d.slug));
else if (SUPABASE_URL && KEY && (corridas || !soloPendientes)) {
  const hechos = await leer(`resumenes_proveedor?select=proveedor&fecha_lectura=gte.${hoy}`);
  if (hechos) resumenes = new Set(conResumen.filter(d => !hechos.some(h => h.proveedor === d.slug)).map(d => d.slug));
  else if (modo === 'programada') resumenes = new Set(conResumen.map(d => d.slug));
}
for (const slug of bloqueados) resumenes.delete(slug);

const trabajos = activos.map(d => ({ slug: d.slug, archivo: d.archivo, robot: true, resumen: resumenes.has(d.slug) ? d.resumen : '' }));
for (const d of conResumen) {
  if (resumenes.has(d.slug) && !activos.includes(d)) trabajos.push({ slug: d.slug, archivo: d.archivo, robot: false, resumen: d.resumen });
}

const lista = JSON.stringify(trabajos);
const pesados = new Set(DISTRIBUIDORES.filter(d => d.pesado).map(d => d.slug));   // 2ª etapa del workflow: de a uno
console.log(`Corrida ${modo}. Robots a correr: ${activos.map(d => d.slug).join(', ') || 'ninguno (todos al día)'}`
  + `. Resúmenes: ${trabajos.filter(t => t.resumen).map(t => t.resumen).join(', ') || 'ninguno'}`);
// Fin de la corrida entera (CORRIDA_LIMITE de cada robot y resumen): 4 min 45 s desde ahora, para que todo termine en 5 min
const limite = Date.now() + LIMITE_CORRIDA_S * 1000;
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `lista=${lista}\nlivianos=${JSON.stringify(trabajos.filter(t => !pesados.has(t.slug)))}\n`
  + `pesados=${JSON.stringify(trabajos.filter(t => pesados.has(t.slug)))}\nlimite=${limite}\n`);
