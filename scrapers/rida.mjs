// rida.mjs — RIDA / Todo Repuestos (todorepuestosdistr.com, portal de clientes con API JSON)
// Login:    POST /api/portal/login {email, password} → { token, cliente: { id, email, razon_social, saldo_cc } }
// Catálogo: GET /api/portal/catalogo (Bearer) → { data: [{ codigo, descripcion, id, imagen, iva, marca, marca_id, oem, precio, rubro,
//           stock, unidad }], lista_id, listas: [{ id, nombre }] } (todo en una respuesta, ~270 KB)
// Errores: solo claves y status (nunca valores: el log de GitHub es público ni datos de la cuenta).
import { correrScraper, env, numero } from './lib/db.mjs';
import { UA, TIEMPO_MAX_MS, esPrincipal } from './lib/sesion.mjs';

export const BASE = 'https://todorepuestosdistr.com';
const claves = o => (o && typeof o === 'object' ? Object.keys(o).join(', ') : typeof o);

/** GET/POST a /api/portal/…: 401/403 = definitivo (final); otros 4xx = error legible con las claves de la respuesta. */
export async function api(ruta, { token, body } = {}) {
  const res = await fetch(`${BASE}/api/portal/${ruta}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'User-Agent': UA, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIEMPO_MAX_MS),
  });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`${ruta} HTTP ${res.status}`), { final: true, status: res.status });
  if (res.status >= 400 && res.status < 500) {
    const j = await res.json().catch(() => null);
    throw new Error(`${ruta} HTTP ${res.status} (claves de la respuesta: ${claves(j) || 'ninguna'})`);
  }
  if (!res.ok) throw new Error(`${ruta} HTTP ${res.status}`);
  return res.json();
}

export async function iniciarSesion() {
  const r = await api('login', { body: { email: env('RIDA_USER'), password: env('RIDA_PASSWORD') } })
    .catch(err => { if (err.final) throw new Error('Login rechazado: revisar RIDA_USER / RIDA_PASSWORD'); throw err; });
  if (!r?.token) throw new Error(`Login rechazado: la respuesta no trae token (claves: ${claves(r)})`);
  return r.token;
}

const precio = v => { const n = typeof v === 'number' ? v : numero(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const txt = v => (v == null ? '' : String(v).trim());

/** Filas para correrScraper. Sin precio en los artículos: error con las CLAVES del primero. */
export function filasDe(r) {
  if (!Array.isArray(r?.data)) throw new Error(`catalogo: formato inesperado (claves: ${claves(r)})`);
  const filas = r.data.map(it => {
    const p = precio(it.precio);
    const img = txt(it.imagen);
    return { codigo: txt(it.codigo), descripcion: txt(it.descripcion), marca: txt(it.marca) || null, rubro: txt(it.rubro) || null,
      precio_lista: p, precio_neto: p, imagen_url: img ? new URL(img, BASE).toString() : null };
  }).filter(f => f.codigo);
  if (r.data.length && !filas.some(f => f.precio_lista != null)) {
    throw new Error(`catalogo: no encontré el precio en los artículos. Claves del primero: ${claves(r.data[0])}`);
  }
  return filas;
}

async function scrape() {
  const r = await api('catalogo', { token: await iniciarSesion() });
  console.log(`[rida] ${r.data?.length ?? 0} artículos; claves de la respuesta: ${claves(r)}`);
  return [...new Map(filasDe(r).map(f => [f.codigo, f])).values()];
}

if (esPrincipal(import.meta.url)) await correrScraper('rida', scrape);
