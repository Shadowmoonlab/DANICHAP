// tests/scrapers-db.test.mjs — registro de cada corrida en scraper_runs (scrapers/lib/db.mjs): toda corrida que termina
// mal deja ok=false y un error legible, y los cortes momentáneos de la base se reintentan en la misma corrida. Sin red.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { supabaseFalso } from './supabase-falso.mjs';

const sb = await supabaseFalso({ activos: { prueba: 3 } });
process.env.SUPABASE_URL = sb.url;
process.env.SUPABASE_SERVICE_KEY = 'clave-de-prueba';
const { correrScraper, pausas, conReintentos, horaDeCorte } = await import('../scrapers/lib/db.mjs');
pausas.escala = 0;   // sin esperas reales entre reintentos

const filas = n => Array.from({ length: n }, (_, i) => ({ codigo: `C${i}`, descripcion: `PIEZA ${i}`, precio_lista: 100 + i, precio_neto: 80 + i }));
const ultimo = () => sb.runs.at(-1);
let fallas = [];
const fallar = (ruta, veces, status = 0, cuerpo) => fallas.push({ ruta, veces, status, cuerpo });

before(() => { sb.fallas = fallas; });
afterEach(() => { process.exitCode = 0; fallas.length = 0; });
after(() => sb.cerrar());

test('corrida que falla: ok=false con el mensaje del error', async () => {
  await correrScraper('prueba', async () => { throw Object.assign(new Error('Login rechazado: revisar X'), { detalle: 'más datos' }); });
  assert.equal(ultimo().ok, false);
  assert.match(ultimo().error, /^Login rechazado: revisar X\nmás datos$/);
  assert.ok(ultimo().fin);
});

test('si cerrar la corrida falla una vez (corte de red), se reintenta y queda ok=false con su error', async () => {
  const s = await supabaseFalso({ activos: { prueba: 3 } });
  process.env.SUPABASE_URL = s.url;
  // db.mjs lee la URL al cargarse: el resto de los tests usa el servidor principal, este usa uno propio en un proceso aparte
  const r = await correrHijo(`
    import { correrScraper, pausas } from './scrapers/lib/db.mjs';
    pausas.escala = 0;
    await correrScraper('prueba', async () => { throw new Error('el sitio devolvió basura'); });
  `, s, [{ ruta: /^scraper_runs\?id=eq\./, veces: 1, status: 0 }]);
  assert.equal(r.codigo, 1);
  assert.equal(s.runs.at(-1).ok, false);
  assert.match(s.runs.at(-1).error, /el sitio devolvió basura/);
  await s.cerrar();
  process.env.SUPABASE_URL = sb.url;
});

test('si no se pudo crear la fila al empezar, igual queda registrada al terminar (ok=false)', async () => {
  fallar(/^scraper_runs\?select=id$/, 5, 500);
  const antes = sb.runs.length;
  await correrScraper('prueba', async () => { throw new Error('caído'); });
  assert.equal(sb.runs.length, antes + 1);
  assert.equal(ultimo().ok, false);
  assert.match(ultimo().error, /caído/);
  assert.ok(ultimo().inicio && ultimo().fin);
});

test('conteo de activos que falla una vez: se reintenta en la misma corrida y la corrida queda OK', async () => {
  fallar(/^precios_distribuidor/, 1, 0);
  await correrScraper('prueba', async () => filas(3));
  assert.equal(ultimo().ok, true, ultimo().error);
  assert.equal(ultimo().productos, 3);
});

test('conteo que falla siempre: "Lista incompleta" legible (tras 3 intentos), lo leído se guarda igual', async () => {
  fallar(/^precios_distribuidor/, 3, 503);
  const antes = sb.pedidos.filter(p => p.ruta === 'precios_distribuidor').length;
  await correrScraper('prueba', async () => filas(3));
  assert.equal(sb.pedidos.filter(p => p.ruta === 'precios_distribuidor').length - antes, 3);
  assert.equal(ultimo().ok, false);
  assert.match(ultimo().error, /^Lista incompleta: no pude contar los activos/);
});

test('guardado con "lock timeout": se reintenta el mismo lote (sin partirlo) y la corrida queda OK', async () => {
  fallar(/^rpc\/sincronizar_precios/, 2, 500, { message: 'canceling statement due to lock timeout' });
  const antes = sb.pedidos.filter(p => p.ruta === 'rpc/sincronizar_precios').length;
  await correrScraper('prueba', async () => filas(60));   // más de 50: antes se partía a la mitad, como un corte por tiempo
  const lotes = sb.pedidos.filter(p => p.ruta === 'rpc/sincronizar_precios').slice(antes);
  assert.equal(lotes.length, 3);
  assert.ok(lotes.every(p => JSON.parse(p.cuerpo).p_rows.length === 60));
  assert.equal(ultimo().ok, true, ultimo().error);
});

test('las filas se guardan ordenadas por código (los lotes no se pisan entre sí)', async () => {
  const antes = sb.pedidos.length;
  await correrScraper('prueba', async () => [{ codigo: 'Z1', descripcion: 'z', precio_neto: 1 }, { codigo: 'A1', descripcion: 'a', precio_neto: 1 },
    { codigo: 'M1', descripcion: 'm', precio_neto: 1 }]);
  const lote = sb.pedidos.slice(antes).find(p => p.ruta === 'rpc/sincronizar_precios');
  assert.deepEqual(JSON.parse(lote.cuerpo).p_rows.map(f => f.codigo), ['A1', 'M1', 'Z1']);
});

test('al terminar no quedan manejadores de corte colgados del proceso', async () => {
  const antes = process.listenerCount('uncaughtException');
  await correrScraper('prueba', async () => filas(3));
  assert.equal(process.listenerCount('uncaughtException'), antes);
  assert.equal(process.listenerCount('SIGTERM'), 0);
});

test('conReintentos: "fetch failed" se reintenta; "Login rechazado" no', async () => {
  let n = 0;
  assert.equal(await conReintentos(async () => { if (++n < 3) throw new TypeError('fetch failed'); return 'ok'; }, { esperasMs: [1, 1] }), 'ok');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(conReintentos(async () => { n++; throw new Error('Login rechazado: x'); }, { esperasMs: [1] }), /Login rechazado/);
  assert.equal(n, 1);
});

// ── Cortes fuera del try (proceso aparte: el corte termina el proceso) ─────────────────────────────────────────────
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
function correrHijo(codigo, servidor, fallasHijo = []) {
  return new Promise(ok => {
    const hijo = spawn(process.execPath, ['--input-type=module', '-e', codigo], {
      cwd: RAIZ, env: { ...process.env, SUPABASE_URL: servidor.url, SUPABASE_SERVICE_KEY: 'k' },
    });
    if (fallasHijo.length) servidor.fallas = fallasHijo;
    let salida = '';
    hijo.stdout.on('data', d => { salida += d; });
    hijo.stderr.on('data', d => { salida += d; });
    hijo.on('close', c => ok({ codigo: c, salida }));
  });
}

test('excepción fuera del try (en un timer): el robot deja ok=false con el error antes de morir', async () => {
  const s = await supabaseFalso();
  const r = await correrHijo(`
    import { correrScraper } from './scrapers/lib/db.mjs';
    await correrScraper('prueba', () => new Promise(() => { setTimeout(() => { throw new Error('explotó afuera'); }, 50); }));
  `, s);
  assert.notEqual(r.codigo, 0);
  assert.equal(s.runs.length, 1, r.salida);
  assert.equal(s.runs[0].ok, false);
  assert.match(s.runs[0].error, /se cortó.*explotó afuera/s);
  assert.ok(s.runs[0].fin);
  await s.cerrar();
});

test('promesa que nunca termina (el proceso se queda sin trabajo): ok=false legible, no ok=null', async () => {
  const s = await supabaseFalso();
  const r = await correrHijo(`
    import { correrScraper } from './scrapers/lib/db.mjs';
    await correrScraper('prueba', () => new Promise(() => {}));
  `, s);
  assert.notEqual(r.codigo, 0);
  assert.equal(s.runs[0].ok, false, r.salida);
  assert.match(s.runs[0].error, /terminó sin resultado/);
  await s.cerrar();
});

test('resumen de cuenta con ROBOT_TIEMPO_MAX_S: un sitio colgado corta a tiempo con error claro', async () => {
  const s = await supabaseFalso();
  const inicio = Date.now();
  const r = await correrHijo(`
    import { correrResumen } from './scrapers/lib/db.mjs';
    process.env.ROBOT_TIEMPO_MAX_S = '1';
    await correrResumen('cromosol', () => new Promise(ok => setTimeout(ok, 60_000)));
  `, s);
  assert.equal(r.codigo, 1);
  assert.ok(Date.now() - inicio < 10_000);
  assert.match(r.salida, /se cortó por tiempo/);
  await s.cerrar();
});

test('horaDeCorte: ROBOT_TIEMPO_MAX_S desde ahora, sin pasar el fin de la corrida entera (CORRIDA_LIMITE − 10 s)', () => {
  const antes = { ...process.env };
  try {
    process.env.ROBOT_TIEMPO_MAX_S = '240'; delete process.env.CORRIDA_LIMITE;
    assert.equal(horaDeCorte(1_000_000), 1_240_000);
    process.env.CORRIDA_LIMITE = '1_100_000'.replace(/_/g, '');
    assert.equal(horaDeCorte(1_000_000), 1_090_000);
    delete process.env.ROBOT_TIEMPO_MAX_S;
    assert.equal(horaDeCorte(1_000_000), 1_090_000);
    delete process.env.CORRIDA_LIMITE;
    assert.equal(horaDeCorte(1_000_000), Infinity);
  } finally { process.env = antes; }
});

test('el conteo de activos va DESPUÉS de guardar (como antes: 10 conteos a la vez al arrancar cargaban la base)', async () => {
  const antes = sb.pedidos.length;
  await correrScraper('prueba', async () => filas(3));
  const rutas = sb.pedidos.slice(antes).map(p => p.ruta);
  assert.ok(rutas.indexOf('precios_distribuidor') > rutas.indexOf('rpc/sincronizar_precios'), rutas.join(' '));
  assert.equal(ultimo().ok, true, ultimo().error);
});

test('lotes de 500 (como el código que andaba): 1200 filas → 3 pedidos de guardado', async () => {
  const antes = sb.pedidos.length;
  sb.activos = { ...sb.activos };
  await correrScraper('prueba', async () => filas(1200));
  const lotes = sb.pedidos.slice(antes).filter(p => p.ruta === 'rpc/sincronizar_precios').map(p => JSON.parse(p.cuerpo).p_rows.length);
  assert.deepEqual(lotes.sort((x, y) => y - x), [500, 500, 200]);
});

test('si no se pudo abrir la corrida, al cerrar busca la que se creó igual (no duplica) y la cierra', async () => {
  // La base crea la fila pero la respuesta se pierde (corte de red después de insertar)
  const antes = sb.runs.length;
  sb.cortarDespuesDeInsertar = 1;
  await correrScraper('prueba', async () => filas(3));
  assert.equal(sb.runs.length, antes + 1, 'una sola fila para la corrida');
  assert.equal(ultimo().ok, true, ultimo().error);
});

test('falta una variable de entorno (secret sin cargar): no se reintenta 3 veces, sale el error enseguida', async () => {
  const inicio = Date.now();
  pausas.escala = 1;
  try {
    await correrScraper('prueba', async () => { throw new Error('Falta la variable de entorno LIDERCAR_USER'); });
  } finally { pausas.escala = 0; }
  assert.ok(Date.now() - inicio < 5000);
  assert.match(ultimo().error, /^Falta la variable de entorno LIDERCAR_USER/);
});

test('el tope de tiempo no corta un guardado en curso: lo deja terminar y la corrida queda OK', async () => {
  const s = await supabaseFalso({ activos: { prueba: 1 } });
  s.demoraGuardadoMs = 2500;   // la base tarda 2,5 s en cada lote
  const r = await correrHijo(`
    import { correrScraper, pausas } from './scrapers/lib/db.mjs';
    process.env.ROBOT_TIEMPO_MAX_S = '2';
    await correrScraper('prueba', async () => [{ codigo: 'A', descripcion: 'a', precio_neto: 1 }]);
  `, s);
  assert.equal(r.codigo, 0, r.salida);
  assert.equal(s.runs.at(-1).ok, true, s.runs.at(-1).error);
  await s.cerrar();
});
