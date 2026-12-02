// distrisuper.mjs — Distrisuper "Lupa" (lupa.distrisuper.com, Next.js, ~25.000 artículos)
// Login:     POST https://apidistri.distrisuper.com/api/auth/login {email: nº de cliente, password} → access_token
// Artículos: GET  https://api-lupa.uc.r.appspot.com/lupa/articles?page=N (Bearer) → { data, hasMore, totalArticles }
// Descuentos del cliente: GET /lupa/clients?particularCode=… → general_discount + descuento por marca.
import { correrScraper, env, numero } from './lib/db.mjs';
import { UA, enParalelo, TIEMPO_MAX_MS, esPrincipal } from './lib/sesion.mjs';

export const AUTH = 'https://apidistri.distrisuper.com';
const API = 'https://api-lupa.uc.r.appspot.com/lupa';
const SIMULTANEOS = 12;
const POR_PAGINA = 500;   // la API acepta limit (por defecto 10): 25.000 artículos en ~50 pedidos

export async function pedir(url, { token, method = 'GET', json, intentos = 3 } = {}) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { method, headers: {
        'User-Agent': UA, Accept: 'application/json',
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      }, body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(TIEMPO_MAX_MS) });
      if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`${url} HTTP ${res.status}`), { final: true });
      if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (err.final || i >= intentos) throw err;
      await new Promise(ok => setTimeout(ok, 2000 * i));
    }
  }
}

/** Login de Lupa → { token, usuario } (usuario = nº de cliente). Lo reusa scrapers/resumen-distrisuper.mjs. */
export async function iniciarSesion() {
  const usuario = env('DISTRISUPER_USER');
  // Solo un 401/403 es clave mal; una caída del sitio (5xx, red) sale tal cual y se reintenta más tarde
  const login = await pedir(`${AUTH}/api/auth/login`, { method: 'POST', json: { email: usuario, password: env('DISTRISUPER_PASSWORD') } })
    .catch(err => { if (/HTTP (401|403)/.test(err.message)) return null; throw err; });
  const token = login?.access_token;
  if (!token) throw new Error('Login rechazado: revisar DISTRISUPER_USER / DISTRISUPER_PASSWORD');
  return { token, usuario };
}

/** Descuento del cliente (respuesta de /lupa/clients): el de la marca si tiene uno propio, si no el general. Sin el dato, error. */
export function descuentosDelCliente(cli) {
  const c = Array.isArray(cli?.data) ? cli.data[0] : (cli?.data ?? cli);
  const general = numero(c?.general_discount);
  if (general == null || general < 0 || general >= 100) throw new Error('No pude leer el descuento del cliente en Lupa (general_discount falta o no es un %): no guardo costos sin descuento');
  const porMarca = new Map((c?.BrandClientsDiscounts ?? []).map(d => {
    const pct = numero(d.percentage);
    if (pct == null || pct < 0 || pct >= 100) throw new Error(`No pude leer el descuento de la marca ${d.brand_code} en Lupa: no guardo costos con otro descuento`);
    return [String(d.brand_code), pct];
  }));
  return { general, porMarca };
}

async function scrape() {
  const { token, usuario } = await iniciarSesion();

  // Descuentos del cliente, nombres de rubro y la 1ª página, a la vez
  const url = n => `${API}/articles?search=&page=${n}&rubroCodes=&brandCar=&modelCar=&brandCodes=&limit=${POR_PAGINA}`;
  const [cli, superRubros, primera] = await Promise.all([
    // Sin el descuento no se sigue: guardaría todos los costos al precio de lista (sin la URL: lleva el nº de cliente)
    pedir(`${API}/clients?particularCode=${encodeURIComponent(usuario)}`, { token })
      .catch(e => { throw new Error(`No pude leer el descuento del cliente en Lupa (${/HTTP \d+/.exec(e.message)?.[0] ?? e.message})`); }),
    pedir(`${API}/articles/getSuperRubros`, { token }).catch(() => null),
    pedir(url(1), { token }),
  ]);

  const { general, porMarca } = descuentosDelCliente(cli);
  console.log(`[distrisuper] descuento general ${general}%, ${porMarca.size} marcas con descuento propio`);

  // Nombre de rubro: los artículos traen solo el código ("00109"); getSuperRubros agrupa códigos con nombre
  const nombreRubro = new Map();
  for (const sr of (superRubros?.data ?? superRubros ?? [])) for (const cod of sr.RUBROS ?? []) nombreRubro.set(cod, sr.DESCRIPCION);

  if (!Array.isArray(primera?.data)) throw new Error('lupa/articles: formato inesperado');
  if (primera.canViewPrices === false) throw new Error('La cuenta no tiene permiso para ver precios');
  const porPagina = Math.max(primera.data.length, 1);
  const paginas = Math.ceil((Number(primera.totalArticles) || porPagina) / porPagina);
  console.log(`[distrisuper] ${primera.totalArticles} artículos en ${paginas} páginas`);

  const resto = await enParalelo(Array.from({ length: paginas - 1 }, (_, i) => i + 2), SIMULTANEOS, async n => {
    const r = await pedir(url(n), { token });
    if (n % 10 === 0) console.log(`[distrisuper] página ${n}/${paginas}`);
    return r.data ?? [];
  });

  const filas = [primera.data, ...resto].flat().filter(a => a.active !== 0).map(a => {
    const lista = numero(a.price_list);
    const desc = porMarca.get(String(a.brand_code)) ?? general;
    return {
      codigo:       String(a.particular_code || a.article_code).trim(),
      descripcion:  String(a.description ?? '').trim(),
      marca:        a.Brand?.brand_name || null,
      rubro:        nombreRubro.get(a.rubro_code) || a.rubro_code || null,
      origen:       null,
      precio_lista: lista,
      precio_neto:  lista == null ? null : Math.round(lista * (1 - desc / 100) * 100) / 100,
      imagen_url:   a.url_photo || null,
    };
  }).filter(f => f.codigo && f.descripcion);
  return [...new Map(filas.map(f => [f.codigo, f])).values()];
}

// Solo corre cuando es el archivo que se ejecutó con node (el robot de resumen de cuenta importa el login)
if (esPrincipal(import.meta.url)) await correrScraper('distrisuper', scrape);
