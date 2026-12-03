// primeraalternativa.mjs — La Primera Alternativa (laprimeraalternativa.com.ar, sitio Django sin API JSON)
// Login: GET /login/ (formulario con csrfmiddlewaretoken) → POST con el usuario y la clave (nombres de campo deducidos del formulario).
// Lista: GET /reporte_productos → descarga directa (Excel/CSV) o página con link/formulario a la descarga (se sigue) o tabla HTML.
//        Se lee con planilla.mjs (leerCsv / leerPlanilla, detector de columnas).
// Si no reconoce el formato, el error dice qué encontró (títulos de columnas y links): nunca datos (el log de GitHub es público).
import { correrScraper, env } from './lib/db.mjs';
import { crearSesion, esPrincipal } from './lib/sesion.mjs';
import { leerPlanilla, leerCsv, filasDeHtml } from './lib/planilla.mjs';

const BASE = 'https://www.laprimeraalternativa.com.ar';
const atributo = (tag, nombre) => new RegExp(String.raw`\b${nombre}\s*=\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] ?? '';

/** Campos del formulario de login: token CSRF y nombres de usuario/clave (1er input de texto/email y el de password). */
export function camposDeLogin(html) {
  const inputs = [...html.matchAll(/<input\b[^>]*>/gi)].map(m => m[0]);
  const por = tipos => inputs.find(i => tipos.includes(atributo(i, 'type').toLowerCase() || 'text') && atributo(i, 'name'));
  const csrf = atributo(inputs.find(i => atributo(i, 'name') === 'csrfmiddlewaretoken') ?? '', 'value');
  const usuario = atributo(por(['text', 'email']) ?? '', 'name');
  const clave = atributo(por(['password']) ?? '', 'name');
  if (!csrf || !usuario || !clave) {
    throw new Error(`Login: no reconozco el formulario (campos: ${inputs.map(i => `${atributo(i, 'name') || '?'}:${atributo(i, 'type') || 'text'}`).join(', ')})`);
  }
  return { csrf, usuario, clave };
}

/** Qué hay en /lista/: links a archivos (Excel/CSV/PDF, sin parámetros) y títulos de columnas, para decidir y para el error. */
export function mirarLista(html) {
  const links = [...new Set([...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)].map(m => m[1].replace(/&amp;/g, '&')))];
  const archivos = links.filter(l => /\.(xlsx?|csv|pdf)(\?|#|$)/i.test(l));
  const titulos = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(m => m[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { archivos, planillas: archivos.filter(l => !/\.pdf(\?|#|$)/i.test(l)), titulos, tabla: /<table/i.test(html) && filasDeHtml(html).length > 1, links };
}

/** Qué hay en una página del reporte: tabla, link de descarga (extensión o palabra clave) o formulario que no sea el login. */
export function mirarReporte(html) {
  const m = mirarLista(html);
  const descarga = m.planillas[0] ?? m.links.find(l => /descarg|export|excel|csv|xls/i.test(l));
  const f = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map(x => x[0]).find(x => !/type\s*=\s*["']password/i.test(x));
  const form = f && { accion: atributo(f.match(/<form\b[^>]*>/i)[0], 'action').replace(/&amp;/g, '&'), metodo: (atributo(f.match(/<form\b[^>]*>/i)[0], 'method') || 'GET').toUpperCase(),
    campos: Object.fromEntries([...f.matchAll(/<input\b[^>]*>/gi)].map(x => x[0]).filter(i => atributo(i, 'name') && atributo(i, 'type').toLowerCase() !== 'submit').map(i => [atributo(i, 'name'), atributo(i, 'value')])) };
  return { ...m, descarga, form };
}

/** Django: la URL lleva barra final; sin barra da 404. Se prueba primero con barra y, si no existe, sin barra. */
export async function pedirReporte(s) {
  const res = await s.pedir('/reporte_productos/');
  return res.status === 404 ? s.pedir('/reporte_productos') : res;
}

/** Baja /reporte_productos: si no es un archivo, sigue el link o formulario de la página (hasta 2 pasos). */
async function bajarReporte(s) {
  let res = await pedirReporte(s);
  for (let paso = 0; ; paso++) {
    const tipo = res.headers.get('content-type') ?? '';
    const nombre = /filename\*?=\s*(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? '';
    if (!res.ok) throw new Error(`reporte_productos HTTP ${res.status}`);
    if (!/text\/html/i.test(tipo)) return { buffer: Buffer.from(await res.arrayBuffer()), tipo, nombre };
    const html = await res.text();
    const m = mirarReporte(html);
    if (m.tabla) return { buffer: Buffer.from(html), tipo, nombre: 'tabla HTML' };
    const aqui = res.url || `${BASE}/reporte_productos`;
    if (paso < 2 && m.descarga) res = await s.pedir(new URL(m.descarga, aqui).toString());
    else if (paso < 2 && m.form) {
      const post = m.form.metodo === 'POST';
      const url = new URL(m.form.accion || aqui, aqui);
      if (!post) for (const [k, v] of Object.entries(m.form.campos)) url.searchParams.set(k, v);
      res = await s.pedir(url.toString(), post ? { method: 'POST', headers: { Referer: aqui }, form: m.form.campos } : {});
    } else {
      const rutas = m.links.map(l => l.split(/[?#]/)[0]).slice(0, 25).join(' ');
      throw new Error(`/reporte_productos: no encontré una planilla (Excel/CSV) ni una tabla de precios (content-type: ${tipo || '?'}). Títulos de columnas: ${m.titulos.slice(0, 15).join(' | ') || '(ninguno)'}. Links: ${rutas}`.slice(0, 600));
    }
  }
}

async function scrape() {
  const s = crearSesion(BASE);
  const f = camposDeLogin(await s.texto('/login/'));
  const res = await s.pedir('/login/', { method: 'POST', headers: { Referer: `${BASE}/login/` },
    form: { csrfmiddlewaretoken: f.csrf, [f.usuario]: env('PRIMERAALT_USER'), [f.clave]: env('PRIMERAALT_PASSWORD') } });
  // Clave rechazada: Django vuelve a mostrar el formulario de login (campo de clave)
  if (res.status === 403 || /type\s*=\s*["']password/i.test(await res.text())) {
    throw new Error('Login rechazado: revisar PRIMERAALT_USER / PRIMERAALT_PASSWORD');
  }

  const { buffer, tipo, nombre } = await bajarReporte(s);
  const esCsv = /csv|text\/plain/i.test(tipo) || /\.(csv|txt)$/i.test(nombre);
  let filas, hoja = 'csv', descartadas = 0;
  try {
    if (esCsv) { try { filas = leerCsv(buffer.toString('utf8')); } catch { /* sin encabezado propio: lo intenta el detector de planilla */ } }
    if (!filas) ({ filas, hoja, descartadas } = leerPlanilla(buffer));
  } catch (err) {
    // leerPlanilla/leerCsv ya muestran solo encabezados (los números salen como #), nunca precios
    throw new Error(`/reporte_productos: no reconozco las columnas (content-type: ${tipo || '?'}, archivo: ${nombre || '(sin nombre)'}, ${buffer.length} bytes). ${err.message}`.slice(0, 800), { cause: err });
  }
  console.log(`[primeraalternativa] ${nombre || tipo}, hoja "${hoja}": ${filas.length} artículos (${descartadas} filas descartadas)`);
  return filas;
}

if (esPrincipal(import.meta.url)) await correrScraper('primeraalternativa', scrape);
