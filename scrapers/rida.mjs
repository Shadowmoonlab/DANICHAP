// rida.mjs — RIDA / Todo Repuestos (todorepuestosdistr.com, portal de clientes con API JSON)
// Login:    POST /api/portal/login {email, password} → { token, cliente: { id, email, razon_social, saldo_cc } }
// Catálogo: GET /api/portal/catalogo (Bearer) → { data: [{ codigo, descripcion, id, imagen, iva, marca, marca_id, oem, precio, rubro,
//           stock, unidad }], lista_id, listas: [{ id, nombre }] } (~270 KB). Corta en 1000 artículos por respuesta: se pagina
//           (parámetro no documentado: se prueba page, pagina, offset+limit y per_page+page, y se usa el que trae códigos nuevos).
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

const CORTE = 1000;   // la API devuelve como máximo 1000 artículos por respuesta
const ESTRATEGIAS = [
  ['?page=N', p => `catalogo?page=${p}`],
  ['?pagina=N', p => `catalogo?pagina=${p}`],
  ['?offset=N&limit=1000', (p, n) => `catalogo?offset=${n}&limit=${CORTE}`],
  ['?per_page=1000&page=N', p => `catalogo?per_page=${CORTE}&page=${p}`],
];
const cant = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const totalDe = r => cant(r.total ?? r.meta?.total ?? r.pagination?.total);
const ultimaDe = r => cant(r.last_page ?? r.meta?.last_page ?? r.pagination?.last_page);

/** Pide todas las páginas del catálogo con `pedir(ruta)` → JSON. Devuelve la 1ª respuesta con `data` completo. */
export async function traerCatalogo(pedir) {
  const primera = await pedir('catalogo');
  if (!Array.isArray(primera?.data) || !primera.data.length) return primera;
  const data = [...primera.data];
  const vistos = new Set(data.map(it => it.codigo));
  const total = totalDe(primera), ultima = ultimaDe(primera);
  // Pide una página y devuelve solo los artículos con código nuevo (vacío si falla, repite o viene vacía)
  const mas = async ruta => {
    const r = await pedir(ruta).catch(err => { if (err.final) throw err; return null; });
    const nuevos = (Array.isArray(r?.data) ? r.data : []).filter(it => !vistos.has(it.codigo));
    for (const it of nuevos) vistos.add(it.codigo);
    data.push(...nuevos);
    return nuevos.length;
  };
  const completo = p => (total != null && data.length >= total) || (ultima != null && p >= ultima);
  if (completo(1)) return primera;
  let elegida;
  for (const e of ESTRATEGIAS) if (await mas(e[1](2, data.length))) { elegida = e; break; }
  if (!elegida) {
    // Ninguna trae más: si la respuesta no llegó al corte, el catálogo estaba entero
    if (data.length < CORTE) return primera;
    throw new Error(`catalogo: la API devolvió ${data.length} artículos (el máximo por respuesta) y ninguna paginación probó funcionar (${ESTRATEGIAS.map(e => e[0]).join(', ')}; claves de la respuesta: ${claves(primera)})`);
  }
  console.log(`[rida] paginación: ${elegida[0]}`);
  for (let p = 3; p <= 200 && !completo(p - 1); p++) if (!await mas(elegida[1](p, data.length))) break;
  return { ...primera, data };
}

async function scrape() {
  const token = await iniciarSesion();
  const r = await traerCatalogo(ruta => api(ruta, { token }));
  console.log(`[rida] ${r.data?.length ?? 0} artículos; claves de la respuesta: ${claves(r)}`);
  return [...new Map(filasDe(r).map(f => [f.codigo, f])).values()];
}

if (esPrincipal(import.meta.url)) await correrScraper('rida', scrape);
