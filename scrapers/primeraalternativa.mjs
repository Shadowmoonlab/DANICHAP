// primeraalternativa.mjs — La Primera Alternativa (laprimeraalternativa.com.ar, sitio Django sin API JSON)
// Login: GET /login/ (formulario con csrfmiddlewaretoken) → POST con el usuario y la clave (nombres de campo deducidos del formulario).
// Lista: GET /lista/ → link a Excel/CSV (se baja y se lee) o tabla HTML (se lee con el detector de columnas de planilla.mjs).
// Si no reconoce el formato, el error dice qué encontró (títulos de columnas y links): nunca datos (el log de GitHub es público).
import { correrScraper, env } from './lib/db.mjs';
import { crearSesion, esPrincipal } from './lib/sesion.mjs';
import { leerPlanilla, filasDeHtml } from './lib/planilla.mjs';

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

async function scrape() {
  const s = crearSesion(BASE);
  const f = camposDeLogin(await s.texto('/login/'));
  const res = await s.pedir('/login/', { method: 'POST', headers: { Referer: `${BASE}/login/` },
    form: { csrfmiddlewaretoken: f.csrf, [f.usuario]: env('PRIMERAALT_USER'), [f.clave]: env('PRIMERAALT_PASSWORD') } });
  // Clave rechazada: Django vuelve a mostrar el formulario de login (campo de clave)
  if (res.status === 403 || /type\s*=\s*["']password/i.test(await res.text())) {
    throw new Error('Login rechazado: revisar PRIMERAALT_USER / PRIMERAALT_PASSWORD');
  }

  const pagina = await s.texto('/lista/');
  const m = mirarLista(pagina);
  let buffer;
  if (m.planillas.length) buffer = await s.binario(new URL(m.planillas[0], `${BASE}/lista/`).toString());
  else if (m.tabla) buffer = Buffer.from(pagina);
  else {
    const rutas = m.links.map(l => l.split(/[?#]/)[0]).slice(0, 25).join(' ');
    throw new Error(`/lista/: no encontré una planilla (Excel/CSV) ni una tabla de precios. ${m.archivos.length ? `Archivos: ${m.archivos.map(l => l.split(/[?#]/)[0]).join(' ')}. ` : ''}Títulos de columnas: ${m.titulos.slice(0, 15).join(' | ') || '(ninguno)'}. Links: ${rutas}`.slice(0, 600));
  }
  const { filas, hoja, descartadas } = leerPlanilla(buffer);
  console.log(`[primeraalternativa] ${m.planillas.length ? 'archivo' : 'tabla HTML'}, hoja "${hoja}": ${filas.length} artículos (${descartadas} filas descartadas)`);
  return filas;
}

if (esPrincipal(import.meta.url)) await correrScraper('primeraalternativa', scrape);
