// goicoechea.mjs — Goicoechea Hnos. (goicoechea.com.ar, PHP + jQuery, ~70.000 artículos)
// Login: POST /account/log/login  (username, password, remember)  → {"success":true}
// Lista: GET /account/downloads/exportExcel/8/csv → lista completa del cliente en un solo archivo (separador |),
//        con el precio neto "calculado y actualizado al momento de la descarga" (página Mi cuenta → Descargas).
// Un solo pedido por día a propósito: recorrer las ~3.500 páginas del buscador son miles de pedidos y el sitio
// empezó a rechazar la cuenta después de dos corridas así. Si el CSV falla, se reintenta en la corrida de las 12/18.
import { correrScraper, env } from './lib/db.mjs';
import { crearSesion } from './lib/sesion.mjs';
import { leerCsv } from './lib/planilla.mjs';
import { createRequire } from 'node:module';

const XLSX = createRequire(import.meta.url)('../vendor/xlsx-0.20.3.full.min.js');

// Saca el primer .csv de un ZIP (el lector ZIP de SheetJS ya está en vendor/: sin dependencias nuevas)
export function csvDelZip(buffer) {
  const zip = XLSX.CFB.read(buffer, { type: 'buffer' });
  const entrada = zip.FileIndex.find(e => e.type === 2 && /\.csv$/i.test(e.name) && e.content?.length);
  if (!entrada) throw new Error(`el ZIP de la lista no trae un .csv (trae: ${zip.FileIndex.map(e => e.name).filter(Boolean).join(', ').slice(0, 200)})`);
  return Buffer.from(entrada.content);
}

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
    let archivo = await s.binario('/account/downloads/exportExcel/8/csv', { tiempoMs: CSV_TIEMPO_MS, intentos: 1 });
    // Desde 12/2026 el sitio manda el CSV comprimido en un ZIP ("PK…" con codigo_corrido_csv_NNNNNN.csv adentro)
    if (archivo[0] === 0x50 && archivo[1] === 0x4b) archivo = csvDelZip(archivo);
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
