// dev/prueba-v22.mjs — Prueba docs/gestion-v22.sql contra la base LOCAL (npm run dev en otra terminal).
// Corre el SQL dos veces (tiene que poder repetirse) y después cada caso como el administrador, dentro de una
// transacción que se deshace al final: no deja nada en la base.
// Uso: npm run test:v22
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PORTS, PG_SUPERUSER, DEV_USERS } from './config.mjs';

const { Client } = createRequire(import.meta.url)('pg');
const db = new Client({ host: '127.0.0.1', port: PORTS.postgres, user: PG_SUPERUSER.user, password: PG_SUPERUSER.password, database: 'postgres' });
try { await db.connect(); } catch { console.error('Primero corré "npm run dev" en otra terminal.'); process.exit(1); }

let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✅' : '❌'} ${texto}`); if (!ok) fallas++; };
const uno = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const num = v => Number(v ?? 0);

const SQL = fs.readFileSync(new URL('../docs/gestion-v22.sql', import.meta.url), 'utf8');
for (const vuelta of [1, 2]) {
  try { await db.query(SQL); revisar(true, `gestion-v22.sql corre sin error (vuelta ${vuelta})`); }
  catch (e) { revisar(false, `gestion-v22.sql vuelta ${vuelta}: ${e.message}`); }
}

/** Corre fn como admin en una transacción que siempre se deshace. Un error inesperado cuenta como falla. */
async function caso(nombre, fn) {
  await db.query('begin');
  try {
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: DEV_USERS.admin.id, role: 'authenticated' })]);
    await db.query('set local role authenticated');
    await fn();
  } catch (e) {
    revisar(false, `${nombre}: error inesperado — ${e.message}`);
  } finally {
    await db.query('rollback');
  }
}
const hoy = async () => (await uno(`select (now() at time zone 'America/Argentina/Buenos_Aires')::date::text as d`)).d;
const efectivoCompras = async fecha => num((await db.query(`select * from public.caja_del_dia($1::date)`, [fecha])).rows
  .find(r => r.medio === 'efectivo')?.compras);

// 1. Compra SIN proveedor cargada hoy con la factura de ayer: sale de la caja de HOY (la de ayer ya está cerrada)
await caso('Compra sin proveedor con fecha de ayer', async () => {
  const d = await hoy();
  const ayer = (await uno(`select ($1::date - 1)::text as d`, [d])).d;
  const [antesHoy, antesAyer] = [await efectivoCompras(d), await efectivoCompras(ayer)];
  await uno(`select public.confirmar_recepcion($1::jsonb) as id`, [JSON.stringify({
    proveedor: null, nro_comprobante: 'V22-CAJA', fecha: ayer, total: 1234, origen: 'manual',
    items: [{ descripcion: 'Prueba caja v22', cantidad: 1, costo_unit: 1234, accion: 'solo' }] })]);
  const [hoyDespues, ayerDespues] = [await efectivoCompras(d), await efectivoCompras(ayer)];
  revisar(hoyDespues - antesHoy === 1234, `la caja de hoy suma la compra: ${antesHoy} → ${hoyDespues}`);
  revisar(ayerDespues === antesAyer, `la caja de ayer (ya cerrada) no cambia: ${antesAyer} → ${ayerDespues}`);
});

// 2. Un presupuesto no se puede vender dos veces (dos pestañas o dos admins tocando Cobrar)
await caso('Presupuesto vendido dos veces', async () => {
  const items = [{ descripcion: 'Prueba presupuesto v22', cantidad: 1, precio_unit: 1000, reponer: false }];
  const p = (await uno(`insert into public.presupuestos (items, total) values ($1::jsonb, 1000) returning id`, [JSON.stringify(items)])).id;
  const vender = () => uno(`select public.registrar_venta($1::jsonb) as id`, [JSON.stringify({ medio_pago: 'efectivo', presupuesto_id: p, items })]);
  const primera = (await vender()).id;
  let msg = '';
  await db.query('savepoint segunda');
  try { await vender(); } catch (e) { msg = e.message; await db.query('rollback to savepoint segunda'); }
  revisar(/ya se vendió/.test(msg), `la segunda venta del mismo presupuesto se rechaza → «${msg || 'se vendió dos veces'}»`);
  const ventas = (await uno(`select count(*)::int n from public.ventas v join public.venta_items i on i.venta_id = v.id
    where i.descripcion = 'Prueba presupuesto v22'`)).n;
  revisar(ventas === 1, `queda una sola venta (hay ${ventas})`);
  // Anular la venta reabre el presupuesto y se puede volver a vender
  await db.query(`select public.anular_venta($1)`, [primera]);
  let otra = null;
  try { otra = (await vender()).id; } catch (e) { msg = e.message; }
  revisar(otra != null, `después de anular la venta, el presupuesto se vuelve a vender${otra ? '' : ` → ${msg}`}`);
});

await db.end();
console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
