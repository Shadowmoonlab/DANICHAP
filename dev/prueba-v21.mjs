// dev/prueba-v21.mjs — Prueba docs/gestion-v21.sql contra la base LOCAL (sin tocar producción).
// La base local no tiene pg_cron, pg_net ni Vault: se simulan con esquemas de prueba (vault.decrypted_secrets y
// net.http_post que anota el pedido en vez de mandarlo) y se borran al terminar. Lo que NO se puede probar acá:
// que pg_cron dispare a horario y que GitHub acepte el pedido (eso se ve en Supabase con las consultas del archivo).
// Uso: npm run dev (o solo la base) y después  npm run test:v21
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PORTS, PG_SUPERUSER } from './config.mjs';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const SQL = fs.readFileSync(`${RAIZ}docs/gestion-v21.sql`, 'utf8');
const SQL_B = fs.readFileSync(`${RAIZ}docs/gestion-v21b.sql`, 'utf8');
const SQL_VIEJO = fs.readFileSync(`${RAIZ}docs/robots-sincronizar.sql`, 'utf8');   // sincronizar_precios de antes de v21b
const conectar = async () => { const c = new pg.Client({ host: '127.0.0.1', port: PORTS.postgres, database: 'postgres', ...PG_SUPERUSER }); await c.connect(); return c; };
let fallas = 0;
const ok = (cond, texto) => { console.log(`  ${cond ? '✅' : '❌'} ${texto}`); if (!cond) fallas++; };

const db = await conectar();
const avisos = [];
db.on('notice', n => avisos.push(n.message));

// 1. Correr cada archivo dos veces: no debe fallar ni duplicar nada
for (const [nombre, sql] of [['gestion-v21.sql', SQL], ['gestion-v21b.sql', SQL_B]]) {
  for (const vuelta of [1, 2]) {
    try { await db.query(sql); ok(true, `${nombre} corre sin error (vuelta ${vuelta})`); }
    catch (e) { ok(false, `${nombre} vuelta ${vuelta}: ${e.message}`); }
  }
}
const funciones = await db.query(`select count(*)::int n from pg_proc where proname = 'disparar_precios_diarios'`);
ok(funciones.rows[0].n === 1, 'una sola función disparar_precios_diarios');

// 2. Simulación de Vault y pg_net (solo si la base no los tiene de verdad)
const tieneVault = (await db.query(`select 1 from pg_namespace where nspname = 'vault'`)).rowCount > 0;
const tieneNet = (await db.query(`select 1 from pg_namespace where nspname = 'net'`)).rowCount > 0;
if (tieneVault || tieneNet) throw new Error('Esta base tiene Vault o pg_net de verdad: esta prueba es solo para la base local');
await db.query(`
  create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
  create schema net; create table net.llamadas (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_milliseconds int);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.llamadas (url, body, headers, timeout_milliseconds) values (url, body, headers, timeout_milliseconds) returning id $$;`);
try {
  avisos.length = 0;
  const sinToken = await db.query(`select public.disparar_precios_diarios('reintento') as id`);
  ok(sinToken.rows[0].id === null && avisos.some(a => /github_dispatch_token/.test(a)), 'sin token en el Vault: no dispara y avisa');

  await db.query(`insert into vault.decrypted_secrets values ('github_dispatch_token', ' token-de-prueba ')`);
  const r = await db.query(`select public.disparar_precios_diarios('programada') as id`);
  const ll = (await db.query('select * from net.llamadas where id = $1', [r.rows[0].id])).rows[0];
  ok(ll?.url === 'https://api.github.com/repos/Shadowmoonlab/DANICHAP/actions/workflows/precios-diarios.yml/dispatches', 'POST a la API de dispatches del workflow');
  ok(JSON.stringify(ll?.body) === JSON.stringify({ ref: 'main', inputs: { modo: 'programada' } }), 'body: ref main + inputs.modo');
  ok(ll?.headers?.Authorization === 'Bearer token-de-prueba', 'token del Vault, sin espacios, en Authorization');
  ok(ll?.headers?.Accept === 'application/vnd.github+json' && !!ll?.headers?.['User-Agent'] && !!ll?.headers?.['X-GitHub-Api-Version'], 'cabeceras que pide GitHub');

  for (const malo of ['todo', null]) {
    const e = await db.query('select public.disparar_precios_diarios($1)', [malo]).then(() => null, err => err);
    ok(e && /Modo inválido/.test(e.message), `modo ${malo}: rechazado`);
  }
  for (const rol of ['anon', 'authenticated', 'service_role']) {
    const e = await db.query(`set role ${rol}; select public.disparar_precios_diarios('reintento');`).then(() => null, err => err);
    await db.query('reset role');
    ok(e && /permission denied/.test(e.message), `${rol} no puede disparar (permiso denegado)`);
  }
  const def = (await db.query(`select prosecdef, proconfig from pg_proc where proname = 'disparar_precios_diarios'`)).rows[0];
  ok(def.prosecdef && def.proconfig?.includes('search_path=""'), 'SECURITY DEFINER con search_path vacío');
} finally {
  await db.query('drop schema vault cascade; drop schema net cascade');
}

// 3. lock_timeout de 30 s dentro de sincronizar_precios: con la sesión en 1 s, espera a que se libere la fila y guarda
const conf = (await db.query(`select proname, proconfig from pg_proc where proname in ('sincronizar_precios', 'desactivar_ausentes')`)).rows;
ok(conf.length === 2 && conf.every(f => f.proconfig?.includes('lock_timeout=30s')), 'sincronizar_precios y desactivar_ausentes con lock_timeout 30s');
const fila = [{ distribuidor: '_prueba_v21', codigo: 'X1', descripcion: 'PRUEBA', precio_lista: 10, precio_neto: 9 }];
await db.query(`select public.sincronizar_precios($1::jsonb, now())`, [JSON.stringify(fila)]);
const a = await conectar(), b = await conectar();
try {
  await a.query(`begin; update public.precios_distribuidor set descripcion = 'TOMADA' where distribuidor = '_prueba_v21' and codigo = 'X1'`);
  await b.query(`set lock_timeout = '1s'`);   // como la API (8 s), pero más corto para que la prueba sea rápida
  const inicio = Date.now();
  const guardado = b.query(`select public.sincronizar_precios($1::jsonb, now()) as n`, [JSON.stringify([{ ...fila[0], precio_neto: 8 }])]);
  setTimeout(() => a.query('commit'), 3000);
  const r = await guardado.then(x => x.rows[0].n, err => err);
  ok(typeof r === 'number' && Date.now() - inicio >= 2500, `guardado esperó a la otra escritura (${((Date.now() - inicio) / 1000).toFixed(1)} s) y guardó: ${r instanceof Error ? r.message : r}`);
} finally {
  await a.end(); await b.end();
  await db.query(`delete from public.precios_distribuidor where distribuidor = '_prueba_v21'`);
}

// 4. v21b: una corrida sin cambios no escribe nada (antes bloqueaba cada fila: reescribía todas las páginas y el WAL)
const N = 20_000;
const lote = (ajuste = 0) => JSON.stringify(Array.from({ length: N }, (_, i) =>
  ({ distribuidor: '_prueba_wal', codigo: `W${i}`, descripcion: `PIEZA ${i}`, precio_lista: 100 + i, precio_neto: 90 + i + (i < 10 ? ajuste : 0) })));
const sincronizar = async filas => (await db.query('select public.sincronizar_precios($1::jsonb, now()) as n', [filas])).rows[0].n;
const walDe = async fn => {
  await db.query('checkpoint');   // como en producción: tras cada checkpoint, la 1ª escritura de una página va entera al WAL
  const a = (await db.query('select pg_current_wal_lsn() as l')).rows[0].l;
  const n = await fn();
  const b = (await db.query('select pg_current_wal_lsn() as l')).rows[0].l;
  return { n, bytes: Number((await db.query('select pg_wal_lsn_diff($1, $2)::bigint as d', [b, a])).rows[0].d) };
};
try {
  await db.query(SQL_VIEJO);
  await sincronizar(lote());   // carga inicial
  const viejo = await walDe(() => sincronizar(lote()));
  await db.query(SQL_B);
  const nuevo = await walDe(() => sincronizar(lote()));
  console.log(`  · ${N} filas sin cambios: antes ${(viejo.bytes / 1e6).toFixed(1)} MB de WAL, con v21b ${(nuevo.bytes / 1e6).toFixed(2)} MB`);
  ok(viejo.n === 0 && nuevo.n === 0, 'sin cambios: 0 filas guardadas (antes y ahora)');
  ok(nuevo.bytes < viejo.bytes / 20, 'v21b: una corrida sin cambios casi no escribe (menos de 1/20 que antes)');
  const cambio = await sincronizar(lote(5));
  const f0 = (await db.query(`select precio_neto, precio_anterior from public.precios_distribuidor where distribuidor = '_prueba_wal' and codigo = 'W0'`)).rows[0];
  ok(cambio === 10 && Number(f0.precio_neto) === 95 && Number(f0.precio_anterior) === 90, 'v21b: los 10 precios que cambiaron se guardan, con su precio anterior');
} finally {
  await db.query(SQL_B);   // la base local queda con v21 + v21b, como producción
  await db.query(`delete from public.precios_distribuidor where distribuidor = '_prueba_wal'`);
}

await db.end();
console.log(fallas ? `\n❌ ${fallas} fallas` : '\n✅ gestion-v21.sql probado');
process.exit(fallas ? 1 : 0);
