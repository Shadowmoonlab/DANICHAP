// lidercar.mjs — Lidercar (lidercar.com.ar, app Angular con API JSON; mismo tipo de API que PR Autopartes)
// Login:     POST /api/Login/authenticate {user, password} → { token, userName, expire, nroCliente, … }
// Artículos: POST /api/Articulos/Buscar (Bearer) { idLineas, idAutos, idRubros, pagina, codigo, general, isNovedades, isOfertas }
//            → { items, totalPage, currentPage }
// Los nombres de los campos de cada artículo no se conocen de antemano (la API salió del código del sitio, sin cuenta a mano):
// el mapeo busca los campos típicos (codigo/descripcion/marca/rubro/precio…). Si no encuentra el precio, la corrida falla con
// los NOMBRES de las claves del primer artículo (nunca valores: el log de GitHub es público).
// Precio: precio_lista = precioLista (o el único precio que venga); precio_neto = el costo del cliente (precioCosto / precioNeto,
// como en PR). El "coeficiente" del cliente (Clientes/changeCoeficiente) es el margen de venta que el cliente carga para mostrar
// precios al público: un precio "con coeficiente" / "de venta" NO es el costo y no se guarda.
import { correrScraper, env, numero } from './lib/db.mjs';
import { UA, enParalelo, TIEMPO_MAX_MS, esPrincipal } from './lib/sesion.mjs';

const BASE = 'https://lidercar.com.ar';
const SIMULTANEOS = 4;
const MAX_PAGINAS = 3000;

async function api(ruta, body, token, { hasta = Infinity } = {}) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${BASE}/api/${ruta}`, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.max(5_000, Math.min(TIEMPO_MAX_MS, hasta + 10_000 - Date.now()))),   // cerca del corte, menos margen
      });
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw Object.assign(new Error(`${ruta} HTTP ${res.status}`), { final: true, status: res.status });
      }
      if (!res.ok) throw new Error(`${ruta} HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (err.final || i >= 3 || Date.now() > hasta) throw err;
      await new Promise(ok => setTimeout(ok, 2000 * i));   // corte momentáneo del sitio
    }
  }
}

// Texto de un campo que puede venir como texto, número u objeto ({ descripcion }, { nombre }…)
const texto = v => {
  if (v == null || v === false) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  if (Array.isArray(v)) return v.map(texto).filter(Boolean).join(' ');
  if (typeof v === 'object') return texto(v.descripcion ?? v.nombre ?? v.detalle ?? v.texto ?? '');
  return '';
};
const primero = (it, claves) => {
  for (const c of claves) {
    const k = Object.keys(it).find(x => x.toLowerCase() === c.toLowerCase());
    if (k && texto(it[k])) return texto(it[k]);
  }
  return '';
};
const precio = v => { const n = typeof v === 'number' ? v : numero(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const NO_ES_COSTO = /coef|venta|sugerid|public|final|iva/i;   // margen de venta del cliente o precio al público
function preciosDe(it) {
  const campos = Object.entries(it).filter(([k, v]) => /precio|price|importe|costo/i.test(k) && precio(v) != null);
  const buscar = re => campos.find(([k]) => re.test(k) && !NO_ES_COSTO.test(k))?.[1];
  const lista = precio(buscar(/lista/i));
  const neto = precio(buscar(/costo|neto|cliente|condesc|bonif/i));
  const unico = precio(campos.find(([k]) => /^(precio|price|importe)$/i.test(k))?.[1]);
  return { precio_lista: lista ?? unico ?? neto, precio_neto: neto ?? unico ?? lista };
}

export function mapear(it) {
  const foto = primero(it, ['imagen', 'foto', 'urlImagen', 'imagenUrl', 'url_foto']);
  return {
    codigo:       primero(it, ['codigo', 'codArticulo', 'codigoArticulo', 'cod', 'articulo', 'sku', 'id']),
    descripcion:  primero(it, ['descripcion', 'descripciones', 'descripcionLarga', 'nombre', 'detalle', 'titulo', 'descripcionCorta']),
    marca:        primero(it, ['marca', 'nombreMarca', 'marcaDescripcion']) || null,
    rubro:        primero(it, ['rubro', 'nombreRubro', 'rubroDescripcion', 'linea']) || null,
    origen:       primero(it, ['origen']) || null,
    ...preciosDe(it),
    imagen_url:   foto ? (foto.startsWith('http') ? foto : null) : null,
  };
}

/** Filas para correrScraper. Sin ningún precio reconocible: error con los nombres de las claves del primer artículo. */
export function filasDe(items) {
  const filas = items.map(mapear).filter(f => f.codigo);
  if (items.length && !filas.some(f => f.precio_lista != null || f.precio_neto != null)) {
    throw new Error(`Articulos/Buscar: no encontré el precio en los artículos. Claves del primero: ${Object.keys(items[0] ?? {}).join(', ')}`);
  }
  return filas;
}

/** Todas las páginas: la 1ª dice cuántas hay (totalPage); el resto de a `simultaneos`. */
export async function leerCatalogo(pedirPagina, { simultaneos = SIMULTANEOS, hasta = Infinity } = {}) {
  const primera = await pedirPagina(1);
  if (!Array.isArray(primera?.items)) {
    throw new Error(`Articulos/Buscar: formato inesperado (¿sesión vencida?). Claves: ${Object.keys(primera ?? {}).join(', ')}`);
  }
  const total = Math.min(Number(primera.totalPage ?? primera.totalPages) || 1, MAX_PAGINAS);
  let cortado = false;
  const resto = await enParalelo(Array.from({ length: total - 1 }, (_, i) => i + 2), simultaneos, async n => {
    if (cortado ||= Date.now() > hasta) return [];
    try { return (await pedirPagina(n)).items ?? []; }
    catch (err) { if (Date.now() <= hasta) throw err; cortado = true; return []; }   // pasada la hora: se guarda lo leído
  });
  const items = [primera.items, ...resto].flat();
  if (cortado) items.incompleta = `se cortó por tiempo con ${items.length} artículos leídos`;
  return items;
}

async function scrape({ hasta } = {}) {
  const login = await api('Login/authenticate', { user: env('LIDERCAR_USER'), password: env('LIDERCAR_PASSWORD') })
    .catch(err => { if (err.final) return null; throw err; });
  if (!login?.token) throw new Error('Login rechazado: revisar LIDERCAR_USER / LIDERCAR_PASSWORD');

  const pagina = n => api('Articulos/Buscar', { idLineas: 0, idAutos: 0, idRubros: 0, pagina: n, codigo: '', general: '',
    isNovedades: false, isOfertas: false }, login.token, { hasta });
  const items = await leerCatalogo(pagina, { hasta });
  // Qué campos manda la API (solo nombres y tipos: nada de precios ni datos de la cuenta)
  console.log(`[lidercar] ${items.length} artículos; campos: ${Object.entries(items[0] ?? {}).map(([k, v]) => `${k}:${Array.isArray(v) ? 'lista' : typeof v}`).join(', ')}`);
  const filas = [...new Map(filasDe(items).map(f => [f.codigo, f])).values()];
  if (items.incompleta) filas.incompleta = items.incompleta;
  return filas;
}

if (esPrincipal(import.meta.url)) await correrScraper('lidercar', scrape);
