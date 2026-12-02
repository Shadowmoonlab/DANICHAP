// db.mjs — Escritura en Supabase para los scrapers (service_role, solo en GitHub Actions)
// Habla directo con la API REST de Supabase (sin @supabase/supabase-js): los robots no necesitan npm install.
import fs from 'node:fs';
import { enParalelo, TIEMPO_MAX_MS } from './sesion.mjs';
import { aNumero } from '../../gestion/listas.js';

const LOTE = 500;
const LOTES_SIMULTANEOS = 2;   // con 7 robots a la vez, más guardados en paralelo traban la base (plan gratis)
// Tope propio del guardado: el corte por tiempo deja de LEER, pero un guardado en curso puede seguir hasta esto más
// (cortarlo a la mitad dejaba la corrida fallida con todo leído, como pasó el 02/12 a las 20:09)
const GUARDADO_MAX_MS = 150_000;
const INTENTOS_CONTEO = 3;   // contar los activos: si la base está cargada (todos los robots guardando a la vez), reintenta
const ESPERAS_CONTEO_MS = [10_000, 30_000];
// La base corta cada pedido a los 5 min (statement_timeout de service_role). El robot espera un poco más: si cortara antes,
// la consulta seguiría corriendo en la base con las filas bloqueadas y el reintento chocaría con ella ("lock timeout")
const TIEMPO_BASE_MS = 5.5 * 60_000;
const MINIMO_LEIDO = 0.85;   // si se lee menos del 85 % de lo que había, no se da de baja nada (lectura cortada)
const MAXIMO_SIN_PRECIO = 0.05;   // más del 5 % sin precio = el sitio no mostró precios (sesión a medias): no se guarda nada
const PRECIO_MAX = 1e9;   // la columna es numeric(12,2): un precio absurdo del sitio no debe tirar abajo toda la corrida

// Un precio en 0 es "sin precio" (artículo sin cotizar), no un precio válido: no debe pisar el anterior
function precioValido(v) {
  return Number.isFinite(v) && v > 0 && v < PRECIO_MAX ? v : null;
}

export function env(nombre) {
  const v = process.env[nombre]?.trim();   // un espacio o salto de línea pegado con el secret rompe el login
  if (!v) throw new Error(`Falta la variable de entorno ${nombre} (secret vacío o sin cargar en GitHub: Settings → Secrets and variables → Actions)`);
  return v;
}

const URL_API = `${env('SUPABASE_URL').replace(/\/$/, '')}/rest/v1`;
const KEY = env('SUPABASE_SERVICE_KEY');

// Tests: pausas.escala = 0 corre los reintentos sin esperar
export const pausas = { escala: 1 };
const esperar = ms => new Promise(ok => setTimeout(ok, ms * pausas.escala));
// Hora de corte del robot que está corriendo (ROBOT_TIEMPO_MAX_S / CORRIDA_LIMITE): ningún pedido a la base espera más allá
let corteActual = Infinity;
const hastaElCorte = ms => Math.max(5_000, Math.min(ms, corteActual - Date.now()));

/** Hora límite (ms) del robot: ROBOT_TIEMPO_MAX_S desde ahora, sin pasar CORRIDA_LIMITE (fin de la corrida entera, lo pone plan.mjs). */
export function horaDeCorte(ahora = Date.now()) {
  const limiteS = Number(process.env.ROBOT_TIEMPO_MAX_S) || 0;
  const corrida = Number(process.env.CORRIDA_LIMITE) || 0;
  return Math.min(limiteS ? ahora + limiteS * 1000 : Infinity, corrida ? corrida - 10_000 : Infinity);
}

async function rest(ruta, { method = 'POST', body, prefer, tiempoMs = TIEMPO_BASE_MS } = {}) {
  const res = await fetch(`${URL_API}/${ruta}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(hastaElCorte(tiempoMs)),   // la base puede tardar con lotes grandes, pero nunca colgarse
  });
  const texto = await res.text();
  if (!res.ok) {
    let motivo = texto.slice(0, 200);
    try { motivo = JSON.parse(texto).message ?? motivo; } catch {}
    throw new Error(`${ruta.split('?')[0]}: ${motivo}`);
  }
  return texto ? JSON.parse(texto) : null;
}

// Errores que no se arreglan reintentando: clave mal, cuenta bloqueada o el sitio pidiendo que bajemos el ritmo.
// Reintentar justo eso es lo que hace que un distribuidor bloquee la cuenta.
// "Falta la variable de entorno": el secret no está cargado en GitHub; reintentarlo es perder 2 minutos.
export const esErrorDefinitivo = err => /^Login rechazado|^Falta la variable de entorno|HTTP (401|403|429)\b/.test(err?.message ?? '');

// Reintenta ante caídas momentáneas del sitio del distribuidor (espera 30 s y 90 s). Con `hasta` (hora límite del robot)
// no empieza un reintento que no llega a terminar: sale el error real (más claro que "se cortó por tiempo")
export async function conReintentos(fn, { intentos = 3, esperasMs = [30_000, 90_000], etiqueta = '', hasta = Infinity } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (err) {
      if (i >= intentos || esErrorDefinitivo(err)) throw err;
      const espera = esperasMs[Math.min(i - 1, esperasMs.length - 1)];
      if (Date.now() + espera * pausas.escala + 30_000 > hasta) throw err;
      console.warn(`[${etiqueta}] intento ${i} falló (${err.message}). Reintento en ${espera / 1000} s…`);
      await esperar(espera);
    }
  }
}

// "canceling statement due to lock timeout" (otra escritura tiene tomadas las mismas filas o el índice): partir el lote no
// ayuda, hay que esperar a que se libere y reintentar el mismo lote
const esBloqueo = err => /lock timeout|deadlock detected/i.test(err.message);

// Guarda un lote; si la base corta por tiempo, lo parte a la mitad y reintenta (nunca pierde la corrida por eso)
async function guardarLote(rpc, lote, visto, intento = 1) {
  try {
    return await rest(`rpc/${rpc}`, { body: { p_rows: lote, p_visto: visto } });
  } catch (err) {
    const llega = espera => Date.now() + espera * pausas.escala + 10_000 < corteActual;
    if (esBloqueo(err) && intento < 5 && llega(3000 * 2 ** (intento - 1))) {   // espera 3, 6, 12 y 24 s (+ un poco al azar: que dos robots no vuelvan juntos)
      console.warn(`[${rpc}] base ocupada (${err.message}): reintento el mismo lote`);
      await esperar(3000 * 2 ** (intento - 1) + Math.random() * 2000);
      return guardarLote(rpc, lote, visto, intento + 1);
    }
    if (lote.length > 50 && /timeout|canceling statement/i.test(err.message)) {
      const mitad = Math.ceil(lote.length / 2);
      return (await guardarLote(rpc, lote.slice(0, mitad), visto)) + (await guardarLote(rpc, lote.slice(mitad), visto));
    }
    if (intento < 5 && !esFuncionInexistente(err) && llega(1000 * 2 ** intento)) {   // corte momentáneo de la base: espera 2, 4, 8 y 16 s
      await esperar(1000 * 2 ** intento);
      return guardarLote(rpc, lote, visto, intento + 1);
    }
    throw err;
  }
}

// PGRST202 "Could not find the function ... in the schema cache" (no confundir con "Could not query ... schema cache", que es pasajero)
const esFuncionInexistente = err => /Could not find the function/i.test(err.message);

// Guarda todas las filas y da de baja lo que el distribuidor ya no lista.
// Con docs/robots-sincronizar.sql solo se escriben las filas que cambiaron; sin ese SQL todavía aplicado,
// usa las funciones anteriores (reescribe todo): los robots funcionan igual en los dos casos.
async function sincronizar(distribuidor, filas, visto, codigosLeidos = filas.map(f => f.codigo), { incompleta } = {}) {
  // Ordenadas por código: los lotes que van a la vez tocan tramos distintos del índice, siempre en el mismo orden
  filas = [...filas].sort((a, b) => (a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 : 0));
  const lotes = Array.from({ length: Math.ceil(filas.length / LOTE) }, (_, i) => filas.slice(i * LOTE, (i + 1) * LOTE));
  let rpc = 'sincronizar_precios';
  let cambios;
  try {
    cambios = await guardarLote(rpc, lotes[0], visto);
  } catch (err) {
    if (!esFuncionInexistente(err)) throw err;
    console.warn(`[${distribuidor}] sin docs/robots-sincronizar.sql en la base: guardo con upsert_precios`);
    rpc = 'upsert_precios';
    cambios = await guardarLote(rpc, lotes[0], visto);
  }
  cambios += (await enParalelo(lotes.slice(1), LOTES_SIMULTANEOS, lote => guardarLote(rpc, lote, visto)))
    .reduce((a, b) => a + b, 0);

  // El robot cortó la lectura a propósito (por tiempo): se guardó lo leído, pero no se da de baja nada
  if (incompleta) return { cambios, bajas: 0, sinBajas: incompleta };
  // Freno: si el sitio devolvió solo una parte (página que falló, API cortada), no se da de baja el resto del catálogo
  const activos = await contarActivos(distribuidor);
  if (activos == null || codigosLeidos.length < activos * MINIMO_LEIDO) {
    const motivo = activos == null ? 'no pude contar los activos' : `leí ${codigosLeidos.length} de ${activos} activos`;
    console.warn(`[${distribuidor}] ${motivo}: esta vez no doy de baja ninguno`);
    return { cambios, bajas: 0, sinBajas: motivo };
  }
  const bajas = rpc === 'sincronizar_precios'
    ? await rest('rpc/desactivar_ausentes', { body: { p_distribuidor: distribuidor, p_codigos: codigosLeidos } })
    : await rest('rpc/desactivar_no_vistos', { body: { p_distribuidor: distribuidor, p_visto: visto } });
  return { cambios, bajas };
}

// Cuántos artículos activos tiene hoy el distribuidor (null si no se pudo saber: entonces no se da de baja nada).
// Con todos los robots guardando a la vez la base puede no contestar a tiempo: 3 intentos (espera 10 y 30 s) antes de
// rendirse; antes con un solo intento la corrida quedaba "Lista incompleta" hasta el reintento de horas después.
async function contarActivos(distribuidor) {
  for (let i = 1; i <= INTENTOS_CONTEO; i++) {
    const total = await contarActivosUnaVez(distribuidor);
    if (total != null) return total;
    if (i === INTENTOS_CONTEO || Date.now() + ESPERAS_CONTEO_MS[i - 1] * pausas.escala + 20_000 > corteActual) break;
    console.warn(`[${distribuidor}] no pude contar los activos (intento ${i}): reintento`);
    await esperar(ESPERAS_CONTEO_MS[i - 1]);
  }
  return null;
}

async function contarActivosUnaVez(distribuidor) {
  try {
    const res = await fetch(`${URL_API}/precios_distribuidor?select=codigo&activo=is.true&distribuidor=eq.${encodeURIComponent(distribuidor)}`, {
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Prefer: 'count=exact', Range: '0-0' },
      signal: AbortSignal.timeout(hastaElCorte(TIEMPO_MAX_MS)),   // sin respuesta = no se sabe: no se da de baja nada
    });
    const total = Number(res.headers.get('content-range')?.split('/')[1]);
    if ((!res.ok && res.status !== 206) || !Number.isFinite(total)) {
      console.warn(`[${distribuidor}] conteo de activos: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 150)}`);
      return null;
    }
    return total;
  } catch (err) {
    console.warn(`[${distribuidor}] conteo de activos: ${err.message}`);
    return null;
  }
}

// Corre un scraper, guarda sus filas y deja registro en scraper_runs.
// `scrape({ hasta })` devuelve [{ codigo, descripcion, marca, rubro, origen, precio_lista, precio_neto, imagen_url }]; si cortó la
// lectura antes de terminar (se le acabó el tiempo), el arreglo trae `incompleta` con el motivo: se guarda lo leído y la
// corrida queda fallida para el reintento.
// Toda corrida que empieza termina con ok=true u ok=false y un error legible, también si el proceso se cae fuera del try
// (excepción en un timer, promesa que nunca termina, GitHub que cancela el trabajo) o pasa ROBOT_TIEMPO_MAX_S.
export async function correrScraper(distribuidor, scrape) {
  const visto = new Date().toISOString();
  const corte = corteActual = horaDeCorte();
  // La fila de scraper_runs se abre en paralelo (no se espera para empezar a leer)
  const corrida = abrirCorrida(distribuidor, visto);
  let fase = 'leyendo el sitio';
  let productos = null;

  // Cortes fuera del try: se registran antes de que el proceso termine. Si el camino normal ya estaba registrando el
  // resultado, se espera ese registro (no se pisa); pase lo que pase, el proceso termina.
  const cortar = async (motivo, codigo = 1) => {
    try {
      if (corrida.cerrando) { await corrida.cerrando; codigo = process.exitCode ?? 0; return; }
      console.error(`[${distribuidor}] ERROR — el robot ${motivo}`);
      resumen(`❌ **${distribuidor}**: el robot ${String(motivo).slice(0, 300)}`);
      await corrida.cerrar({ ok: false, productos, error: `El robot ${motivo}. Queda para el reintento.`.slice(0, 4000) });
    } catch (err) {
      console.error(`[${distribuidor}] no pude registrar el corte: ${err?.message ?? err}`);
    } finally {
      process.exit(codigo);
    }
  };
  const motivoDe = err => (err?.message || String(err)).slice(0, 500);
  const manejadores = {
    uncaughtException: err => cortar(`se cortó por un error inesperado (${fase}): ${motivoDe(err)}`),
    unhandledRejection: err => cortar(`se cortó por un error inesperado (${fase}): ${motivoDe(err)}`),
    SIGTERM: () => cortar(`fue cancelado por GitHub (${fase})`),
    SIGINT: () => cortar(`fue cancelado por GitHub (${fase})`),
    beforeExit: () => cortar(`terminó sin resultado: una espera quedó colgada (${fase})`),
  };
  for (const [evento, fn] of Object.entries(manejadores)) process.on(evento, fn);
  const segundos = Math.round((corte - Date.now()) / 1000);
  let reloj = Number.isFinite(corte)
    ? setTimeout(() => cortar(`se cortó por tiempo: pasó los ${segundos} s (${fase})`), Math.max(0, corte - Date.now())) : null;

  try {
    // La lectura deja 40 s para guardar antes del corte (si el robot sabe cortar a tiempo, ver pr.mjs y lidercar.mjs)
    const crudas = await conReintentos(() => scrape({ hasta: corte - 40_000 }), { etiqueta: distribuidor, hasta: corte });
    const incompleta = crudas?.incompleta;
    const leidas = crudas.map(f => ({
      ...f, distribuidor, codigo: String(f.codigo ?? '').trim(),
      precio_lista: precioValido(f.precio_lista), precio_neto: precioValido(f.precio_neto),
    })).filter(f => f.codigo);
    const filas = [...new Map(leidas.map(f => [f.codigo, f])).values()];   // un código repetido rompe el upsert
    productos = filas.length;
    if (filas.length === 0) throw new Error('El distribuidor no devolvió productos');
    // Sin descripción (vacía, o "false" de una celda vacía de Excel) un artículo no se encuentra buscando palabras:
    // se le pone "Sin descripción · rubro" (se encuentra por código) y, si son muchos, la corrida avisa
    let sinDescripcion = 0;
    for (const f of filas) {
      if (!String(f.descripcion ?? '').trim() || /^(false|true|null|undefined|nan)$/i.test(String(f.descripcion).trim())) {
        sinDescripcion++;
        f.descripcion = ['Sin descripción', f.rubro, f.marca].filter(Boolean).join(' · ');
      }
    }
    if (sinDescripcion) console.warn(`[${distribuidor}] ${sinDescripcion} de ${filas.length} artículos sin descripción`);
    // Un artículo sin precio (0 o vacío) NO se guarda: pisaría el precio bueno que ya tenía. Sigue contando como
    // "visto" (no se da de baja). Si son muchos, el sitio no mostró precios (sesión a medias): no se toca nada.
    const sinPrecio = filas.filter(f => f.precio_lista == null && f.precio_neto == null);
    if (sinPrecio.length > filas.length * MAXIMO_SIN_PRECIO) {
      throw new Error(`El sitio devolvió ${sinPrecio.length} de ${filas.length} artículos sin precio (¿sesión sin precios?): no se guardó nada`);
    }
    const conPrecio = filas.filter(f => f.precio_lista != null || f.precio_neto != null);
    if (sinPrecio.length) console.warn(`[${distribuidor}] ${sinPrecio.length} artículos sin precio: quedan con el precio anterior`);

    fase = `guardando ${conPrecio.length} artículos`;
    // Desde acá el corte ya no es el de la lectura: el guardado tiene su propio tope (GUARDADO_MAX_MS más)
    if (reloj) {
      clearTimeout(reloj);
      corteActual = Math.max(corte, Date.now()) + GUARDADO_MAX_MS;
      reloj = setTimeout(() => cortar(`se cortó por tiempo guardando: el guardado pasó los ${GUARDADO_MAX_MS / 1000} s extra (${fase})`),
        corteActual - Date.now());
    }
    const { cambios, bajas, sinBajas } = await sincronizar(distribuidor, conPrecio, visto, filas.map(f => f.codigo), { incompleta });
    fase = 'registrando el resultado';

    // Lectura incompleta (menos del 85 % de lo que había): los precios leídos se guardan, pero la corrida queda
    // como fallida para que se reintente en el día y el panel lo muestre (antes quedaba "OK" y el resto, viejo)
    if (sinDescripcion > filas.length * 0.2) {
      await corrida.cerrar({ ok: false, productos: filas.length, error: `${sinDescripcion} de ${filas.length} artículos llegaron sin descripción (no se encuentran buscando): revisar el robot` });
      resumen(`⚠️ **${distribuidor}**: ${sinDescripcion} de ${filas.length} sin descripción`);
      process.exitCode = 1;
      return;
    }
    if (sinBajas) {
      await corrida.cerrar({ ok: false, productos: filas.length, error: `Lista incompleta: ${sinBajas}. Se guardaron los leídos; se reintenta.` });
      console.warn(`[${distribuidor}] INCOMPLETO — ${filas.length} productos (${cambios} con cambios), ${sinBajas}`);
      resumen(`⚠️ **${distribuidor}**: incompleto (${sinBajas}); ${cambios} nuevos o con cambios`);
      process.exitCode = 1;
      return;
    }
    await corrida.cerrar({ ok: true, productos: filas.length });
    console.log(`[${distribuidor}] OK — ${filas.length} productos (${cambios} nuevos o con cambios), ${bajas} dados de baja`);
    resumen(`✅ **${distribuidor}**: ${filas.length} productos (${cambios} nuevos o con cambios), ${bajas} dados de baja`);
  } catch (err) {
    await corrida.cerrar({ ok: false, error: [err.message || String(err), err.detalle].filter(Boolean).join('\n').slice(0, 4000) });
    console.error(`[${distribuidor}] ERROR — ${err.message || err}`);
    resumen(`❌ **${distribuidor}**: ${String(err.message || err).slice(0, 300)}`);
    process.exitCode = 1;
  } finally {
    clearTimeout(reloj);
    for (const [evento, fn] of Object.entries(manejadores)) process.off(evento, fn);
  }
}

// Fila de scraper_runs de esta corrida. Se abre sin frenar al robot, con UN solo intento: si la base tarda y la respuesta
// se pierde, reintentar duplicaba la fila (02/12: dos filas de Fal, una OK y otra "huérfana" que después quedó fallida).
// Al cerrar, si no hay id, primero se busca la fila por (distribuidor, inicio) y solo si no existe se inserta completa.
// cerrar() corre una sola vez (un segundo llamado devuelve el mismo registro), reintenta 3 veces y nunca falla en silencio:
// si no pudo registrar, lo dice y el proceso sale con error (el paso "Registrar falla" del workflow la cierra igual).
function abrirCorrida(distribuidor, inicio) {
  const abierta = rest('scraper_runs?select=id', { body: { distribuidor, inicio }, prefer: 'return=representation', tiempoMs: 30_000 })
    .then(fila => fila?.[0]?.id ?? null)
    .catch(err => { console.warn(`[${distribuidor}] no pude abrir la corrida en scraper_runs (${err.message}): la registro al terminar`); return null; });
  const buscar = () => rest(`scraper_runs?select=id&distribuidor=eq.${encodeURIComponent(distribuidor)}&inicio=eq.${encodeURIComponent(inicio)}`,
    { method: 'GET', tiempoMs: 15_000 }).then(f => f?.[0]?.id ?? null);
  const corrida = {
    cerrando: null,
    cerrar(datos) {
      return (corrida.cerrando ??= (async () => {
        let id = await abierta;
        // Un error puede traer bytes binarios (p.ej. un ZIP leído como texto): Postgres rechaza \u0000 ("unsupported Unicode
        // escape sequence") y la corrida quedaba sin registrar. Se guardan solo caracteres imprimibles.
        const limpio = typeof datos.error === 'string'
          ? datos.error.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F�]/g, '').slice(0, 4000) : datos.error;
        const fila = { ...datos, error: limpio, fin: new Date().toISOString() };
        for (let i = 1; i <= 3; i++) {
          try {
            id ??= await buscar().catch(() => null);   // sin poder buscar, se inserta: peor es no registrar
            if (id) await rest(`scraper_runs?id=eq.${id}`, { method: 'PATCH', body: fila, tiempoMs: 15_000 });
            else await rest('scraper_runs', { body: { distribuidor, inicio, ...fila }, prefer: 'return=minimal', tiempoMs: 15_000 });
            return true;
          } catch (err) {
            console.warn(`[${distribuidor}] no pude registrar el resultado en scraper_runs (intento ${i}: ${err.message})`);
            if (i < 3) await esperar(1000 * 3 ** (i - 1));
          }
        }
        console.error(`[${distribuidor}] ERROR — el resultado (${datos.ok ? 'OK' : datos.error}) NO quedó registrado en scraper_runs`);
        process.exitCode = 1;
        return false;
      })());
    },
  };
  return corrida;
}

// ¿El robot de precios de esta cuenta dio "Login rechazado" hoy? Entonces el de resumen no prueba la misma clave
// (cada intento fallido acerca el bloqueo de la cuenta de Daniel). Sin poder saberlo, prueba igual.
async function claveRechazadaHoy(distribuidor) {
  const desde = `${new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)}T03:00:00.000Z`;   // 00:00 en Argentina
  const filas = await rest(`scraper_runs?select=ok,error&distribuidor=eq.${encodeURIComponent(distribuidor)}&fin=gte.${desde}&order=inicio.desc&limit=1`,
    { method: 'GET', tiempoMs: 10_000 }).catch(() => null);
  return !!filas?.[0] && !filas[0].ok && /^Login rechazado/.test(filas[0].error ?? '');
}

// Corre un robot de resumen de cuenta (scrapers/resumen-*.mjs) y guarda una fila en resumenes_proveedor (docs/gestion-v19.sql).
// `leer` devuelve { saldo, detalle: [comprobantes impagos], datos: {cabecera} }. No usa scraper_runs (esa tabla decide los
// reintentos de los robots de precios). Por consola y en el resumen de GitHub van solo cantidades: el repo es público.
export async function correrResumen(proveedor, leer) {
  const etiqueta = `resumen ${proveedor}`;
  // Tope de tiempo (ROBOT_TIEMPO_MAX_S): un sitio colgado no estira la corrida; mañana (o en el reintento) se lee de nuevo
  const corte = corteActual = horaDeCorte();
  const segundos = Math.round((corte - Date.now()) / 1000);
  const reloj = Number.isFinite(corte) ? setTimeout(() => {
    console.error(`[${etiqueta}] ERROR — se cortó por tiempo: pasó los ${segundos} s`);
    resumen(`❌ **${etiqueta}**: se cortó por tiempo (${segundos} s)`);
    process.exit(1);
  }, Math.max(0, corte - Date.now())) : null;
  try {
    if (await claveRechazadaHoy(proveedor)) {
      console.warn(`[${etiqueta}] hoy el robot de precios dio "Login rechazado": no pruebo la misma clave`);
      resumen(`⏭️ **${etiqueta}**: no se probó (clave rechazada hoy)`);
      return;
    }
    const r = await conReintentos(leer, { etiqueta, intentos: 2, esperasMs: [5_000], hasta: corte });
    const saldo = Number(r?.saldo);
    if (!Number.isFinite(saldo) || Math.abs(saldo) >= 1e12) throw new Error('El resumen no trae un saldo válido');
    const detalle = Array.isArray(r.detalle) ? r.detalle : [];
    await rest('resumenes_proveedor', { body: { proveedor, saldo_segun_proveedor: Math.round(saldo * 100) / 100, detalle, datos: r.datos ?? {} },
      prefer: 'return=minimal', tiempoMs: 20_000 });
    console.log(`[${etiqueta}] OK — guardado (${detalle.length} comprobantes impagos)`);
    resumen(`✅ **${etiqueta}**: ${detalle.length} comprobantes impagos`);
  } catch (err) {
    console.error(`[${etiqueta}] ERROR — ${err.message || err}`);
    resumen(`❌ **${etiqueta}**: ${String(err.message || err).slice(0, 300)}`);
    process.exitCode = 1;
  } finally {
    clearTimeout(reloj);
  }
}

// Resumen visible en la página de la corrida de GitHub Actions
function resumen(linea) {
  try {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, linea + '\n');
  } catch {}   // no poder escribir el resumen de GitHub no debe tapar el resultado del robot
}


// Mismo lector que las planillas: "1.234,56", "1,234.56", "$ 10.021" y números ya numéricos
export const numero = aNumero;
