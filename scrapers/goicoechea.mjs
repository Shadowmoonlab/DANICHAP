// goicoechea.mjs — Goicoechea Hnos. (goicoechea.com.ar, PHP + jQuery, ~70.000 artículos)
// Login: POST /account/log/login  (username, password, remember)  → {"success":true}
// Lista: GET /account/downloads/exportExcel/8/csv → lista completa del cliente en un solo archivo (separador |),
//        con el precio neto "calculado y actualizado al momento de la descarga" (página Mi cuenta → Descargas).
// Un solo pedido por día a propósito: recorrer las ~3.500 páginas del buscador son miles de pedidos y el sitio
// empezó a rechazar la cuenta después de dos corridas así. Si el CSV falla, se reintenta en la corrida de las 12/18.
import { correrScraper, env } from './lib/db.mjs';
import { crearSesion } from './lib/sesion.mjs';
import { leerCsv } from './lib/planilla.mjs';

const BASE = 'https://goicoechea.com.ar';
const AJAX = { 'X-Requested-With': 'XMLHttpRequest' };
const MINIMO_CSV = 10_000;
const CSV_TIEMPO_MS = 150_000;

async function scrape() {
  const s = crearSesion(BASE);
  await s.pedir('/');
  const login = await s.json('/account/log/login', { method: 'POST', headers: AJAX,
    form: { username: env('GOICOECHEA_USER'), password: env('GOICOECHEA_PASSWORD'), remember: 'true' } });
  if (login?.success !== true) {
    const motivo = String(login?.message ?? login?.error ?? login?.msg ?? '').slice(0, 120);
    throw new Error(`Login rechazado${motivo ? ` ("${motivo}")` : ''}: revisar GOICOECHEA_USER / GOICOECHEA_PASSWORD`);
  }

  try {
    // El sitio arma la lista (~70.000 precios del cliente) al pedirla: puede tardar más que un pedido común. Un solo intento
    // con más margen: antes eran 3 intentos de 60 s (3 descargas pesadas seguidas) y la corrida del 02/12 se fue en eso
    const archivo = await s.binario('/account/downloads/exportExcel/8/csv', { tiempoMs: CSV_TIEMPO_MS, intentos: 1 });
    let texto = archivo.toString('utf8');
    if (texto.includes('�')) texto = archivo.toString('latin1');
    if (/^\s*<(!doctype|html)/i.test(texto)) throw new Error('el sitio devolvió una página en vez de la lista CSV');
    // El CSV de Goicoechea mezcla codificaciones viejas (DOS): "CIGUE¥AL" = CIGÜEÑAL, "Ca±o" = Caño, "N¦ 1" = Nº 1
    const arreglar = d => String(d ?? '').replace(/¥/g, 'Ñ').replace(/[¤±]/g, 'ñ').replace(/¦/g, 'º');
    const filas = leerCsv(texto).map(f => ({ ...f, descripcion: arreglar(f.descripcion) }));   // sin fotos: upsert_precios conserva las que ya había
    if (filas.length < MINIMO_CSV) throw new Error(`la lista CSV trajo solo ${filas.length} artículos`);
    console.log(`[goicoechea] CSV: ${filas.length} artículos`);
    return [...new Map(filas.map(f => [f.codigo, f])).values()];
  } finally {
    // No dejar sesiones abiertas en la cuenta de Daniel (un intento corto: un logout colgado no se come el tiempo del robot)
    await s.pedir('/account/log/logout', { intentos: 1, tiempoMs: 10_000 }).catch(() => {});
  }
}

await correrScraper('goicoechea', scrape);
