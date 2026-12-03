// dev/prueba-v23.mjs — Prueba docs/gestion-v23.sql contra la base LOCAL (npm run dev en otra terminal).
// Corre el SQL dos veces (tiene que poder repetirse) y después cada caso como el administrador, dentro de una
// transacción que se deshace al final: no deja nada en la base. Datos ficticios.
// Uso: npm run test:v23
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

const SQL = fs.readFileSync(new URL('../docs/gestion-v23.sql', import.meta.url), 'utf8');
for (const vuelta of [1, 2]) {
  try { await db.query(SQL); revisar(true, `gestion-v23.sql corre sin error (vuelta ${vuelta})`); }
  catch (e) { revisar(false, `gestion-v23.sql vuelta ${vuelta}: ${e.message}`); }
}

async function caso(nombre, fn, quien = DEV_USERS.admin.id) {
  await db.query('begin');
  try {
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: quien, role: 'authenticated' })]);
    await db.query('set local role authenticated');
    await fn();
  } catch (e) {
    revisar(false, `${nombre}: error inesperado — ${e.message}`);
  } finally {
    await db.query('rollback');
  }
}
const falla = async sql => { await db.query('savepoint s'); try { await db.query(sql); return ''; } catch (e) { await db.query('rollback to savepoint s'); return e.message; } };
// Proveedor ficticio solo para la prueba (se deshace con la transacción)
const provPrueba = async (plazo = 30) => db.query(`insert into public.proveedores (slug, nombre, plazo_dias) values ('v23prueba', 'Proveedor V23', $1)`, [plazo]);
const compra = async (fecha, total, nro) => (await uno(`select public.confirmar_recepcion($1::jsonb) as id`, [JSON.stringify({
  proveedor: 'v23prueba', nro_comprobante: nro, fecha, total, origen: 'manual',
  items: [{ descripcion: 'Prueba v23', cantidad: 1, costo_unit: total, accion: 'solo' }] })])).id;
const saldo = async () => num((await db.query(`select * from public.cc_proveedores()`)).rows.find(r => r.proveedor === 'v23prueba')?.saldo);

// 1. Cheque: se guardan número, banco y emisor; cobrado y rechazado
await caso('Libro de cheques', async () => {
  await provPrueba();
  const c = await compra('2026-11-01', 1000, 'V23-1');
  const pago = (await uno(`select public.registrar_pago_proveedor($1::jsonb) as id`, [JSON.stringify({
    proveedor: 'v23prueba', monto: 1000, medio: 'cheque', cheque_fecha_cobro: '2026-12-20', cheque_numero: ' 12345678 ',
    cheque_banco: 'Banco Ficticio', cheque_emisor: 'tercero', aplicaciones: [{ recepcion_id: c, monto: 1000 }] })])).id;
  const p = await uno(`select * from public.pagos_proveedor where id = $1`, [pago]);
  revisar(p.cheque_numero === '12345678' && p.cheque_banco === 'Banco Ficticio' && p.cheque_emisor === 'tercero' && p.cheque_estado === 'pendiente',
    `el cheque guarda número, banco, emisor y queda pendiente (${p.cheque_numero}, ${p.cheque_banco}, ${p.cheque_emisor}, ${p.cheque_estado})`);
  revisar(await saldo() === 0, 'el pago con cheque salda la compra');
  // Efectivo: los datos del cheque no se guardan aunque vengan
  const ef = (await uno(`select public.registrar_pago_proveedor($1::jsonb) as id`, [JSON.stringify({ proveedor: 'v23prueba', monto: 1, medio: 'efectivo', cheque_numero: '999' })])).id;
  revisar((await uno(`select cheque_numero from public.pagos_proveedor where id = $1`, [ef])).cheque_numero === null, 'en efectivo no se guarda número de cheque');
  revisar(/no es un cheque/.test(await falla(`select public.marcar_cheque(${ef}, 'cobrado')`)), 'marcar un pago en efectivo como cheque se rechaza');
  revisar(/propio o de un tercero/.test(await falla(`select public.registrar_pago_proveedor('{"proveedor":"v23prueba","monto":1,"medio":"cheque","cheque_emisor":"otro"}'::jsonb)`)),
    'emisor desconocido se rechaza');
  revisar(/desconocido/.test(await falla(`select public.marcar_cheque(${pago}, 'perdido')`)), 'estado desconocido se rechaza');

  await db.query(`select public.marcar_cheque($1, 'cobrado')`, [pago]);
  const cob = await uno(`select cheque_estado, cheque_estado_fecha, anulado from public.pagos_proveedor where id = $1`, [pago]);
  revisar(cob.cheque_estado === 'cobrado' && cob.cheque_estado_fecha && !cob.anulado, 'cobrado: guarda la fecha y el pago sigue valiendo');
  await db.query(`select public.marcar_cheque($1, 'pendiente')`, [pago]);
  revisar((await uno(`select cheque_estado_fecha from public.pagos_proveedor where id = $1`, [pago])).cheque_estado_fecha === null, 'se puede volver a pendiente');
  await db.query(`select public.marcar_cheque($1, 'rechazado')`, [pago]);
  const rec = await uno(`select cheque_estado, anulado from public.pagos_proveedor where id = $1`, [pago]);
  revisar(rec.cheque_estado === 'rechazado' && rec.anulado, 'rechazado: el pago se anula');
  revisar(await saldo() === 1000 - 1, `rechazado: vuelve la deuda (saldo ${await saldo()})`);
  revisar(/ya figura rechazado/.test(await falla(`select public.marcar_cheque(${pago}, 'cobrado')`)), 'un cheque rechazado no se puede marcar cobrado');
});

// 1b. Rechazar un cheque anula también su nota de descuento por pronto pago (y no la de otro pago)
await caso('Cheque rechazado con descuento', async () => {
  await provPrueba();
  const pago = (await uno(`select public.registrar_pago_proveedor($1::jsonb) as id`, [JSON.stringify({ proveedor: 'v23prueba', monto: 950, medio: 'cheque', cheque_emisor: 'propio' })])).id;
  const nota = async motivo => (await uno(`select public.registrar_nota_proveedor($1::jsonb) as id`, [JSON.stringify({ proveedor: 'v23prueba', tipo: 'credito', monto: 50, motivo })])).id;
  const suya = await nota(`Descuento por pronto pago 5% · pago Nº ${pago}`);
  const ajena = await nota(`Descuento por pronto pago 5% · pago Nº ${pago}1`);
  await db.query(`select public.marcar_cheque($1, 'rechazado')`, [pago]);
  const estado = async id => (await uno(`select anulado from public.notas_proveedor where id = $1`, [id])).anulado;
  revisar(await estado(suya), 'rechazado: la nota de descuento de ese pago se anula');
  revisar(!(await estado(ajena)), 'rechazado: la nota de otro pago no se toca');
});

// 2. Un cliente no puede marcar cheques ni ver vencimientos
await caso('Cliente sin permiso', async () => {
  revisar(/Solo el administrador/.test(await falla(`select public.marcar_cheque(1, 'cobrado')`)), 'cliente: marcar_cheque se rechaza');
  revisar(/Solo el administrador/.test(await falla(`select * from public.cc_vencimientos()`)), 'cliente: cc_vencimientos se rechaza');
  revisar(/row-level security|permission/.test(await falla(`insert into public.resumenes_proveedor (proveedor, saldo_segun_proveedor) values ('dm', 1)`)),
    'cliente: no puede guardar un resumen');
}, DEV_USERS.cliente.id);

// 3. Vencimientos: vencida, por vencer (7 días), lejana y cubierta por un pago a cuenta
await caso('Vencimientos', async () => {
  await provPrueba(30);
  const hoy = '2026-12-02';
  const vieja = await compra('2026-10-01', 500, 'V23-VIEJA');    // venció el 31/10
  await compra('2026-11-05', 700, 'V23-PRONTO');                 // vence el 05/12
  await compra('2026-11-30', 900, 'V23-LEJOS');                  // vence el 30/12: no aparece
  let filas = (await db.query(`select * from public.cc_vencimientos($1::date)`, [hoy])).rows.filter(r => r.proveedor === 'v23prueba');
  revisar(filas.map(r => r.nro_comprobante).join(',') === 'V23-VIEJA,V23-PRONTO', `vencida y por vencer, la más urgente primero: ${filas.map(r => r.nro_comprobante)}`);
  const vence = (await uno(`select vence::text as v from public.cc_vencimientos($1::date) where nro_comprobante = 'V23-VIEJA'`, [hoy])).v;
  revisar(vence === '2026-10-31', `vence = fecha + plazo (${vence})`);
  // Pago a cuenta de 600: cancela la vieja (500) y 100 de la siguiente
  await uno(`select public.registrar_pago_proveedor($1::jsonb) as id`, [JSON.stringify({ proveedor: 'v23prueba', monto: 600, medio: 'efectivo' })]);
  filas = (await db.query(`select * from public.cc_vencimientos($1::date)`, [hoy])).rows.filter(r => r.proveedor === 'v23prueba');
  revisar(filas.length === 1 && num(filas[0].queda) === 600, `el pago a cuenta cancela primero la más vieja: ${filas.map(r => `${r.nro_comprobante}=${r.queda}`)}`);
  // Sin plazo de pago no vence nunca
  await db.query(`update public.proveedores set plazo_dias = null where slug = 'v23prueba'`);
  filas = (await db.query(`select * from public.cc_vencimientos($1::date)`, [hoy])).rows.filter(r => r.proveedor === 'v23prueba');
  revisar(filas.length === 0, 'sin plazo de pago no figura');
  revisar(vieja > 0, 'compra de prueba cargada');
});

// 4. Descuento por pronto pago y resumen desde PDF (admin)
await caso('Descuento y resumen', async () => {
  await provPrueba();
  await db.query(`update public.proveedores set descuentos = '[{"nombre":"pagando a 7 días","pct":5},{"nombre":"contado","pct":2.5}]' where slug = 'v23prueba'`);
  const p = await uno(`select descuentos from public.proveedores where slug = 'v23prueba'`);
  revisar(p.descuentos.length === 2 && p.descuentos[1].pct === 2.5, 'el proveedor guarda varios descuentos');
  revisar(/check/.test(await falla(`update public.proveedores set descuentos = '[{"nombre":"mal","pct":120}]' where slug = 'v23prueba'`)), 'un descuento de 120% se rechaza');
  revisar(/check/.test(await falla(`update public.proveedores set descuentos = '[{"nombre":"sin %"}]' where slug = 'v23prueba'`)), 'un descuento sin % se rechaza');
  revisar(/check/.test(await falla(`update public.proveedores set descuentos = '[{"nombre":"texto","pct":"5"}]' where slug = 'v23prueba'`)), 'un % escrito como texto se rechaza');
  revisar(/check/.test(await falla(`update public.proveedores set descuentos = '{"pct":5}' where slug = 'v23prueba'`)), 'descuentos que no son una lista se rechazan');
  revisar(/check/.test(await falla(`update public.proveedores set descuentos = '[{"nombre":1,"pct":5}]' where slug = 'v23prueba'`)), 'un nombre que no es texto se rechaza');
  const r = await uno(`insert into public.resumenes_proveedor (proveedor, saldo_segun_proveedor, detalle, datos)
    values ('v23prueba', 1500, '[{"comprobante":"FC 0001-00000001","saldo":1500}]', '{"origen":"pdf"}') returning id`);
  revisar(r?.id > 0, 'el admin puede guardar un resumen leído de un PDF');
});

await db.end();
console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
