// gestion/inicio.js — Pestaña Inicio: el resumen del negocio de un vistazo. Cada bloque se carga solo y en paralelo:
// si uno falla muestra "no se pudo cargar" y los demás siguen. Las cuentas están en inicio-calc.js.
import {
  $, h, icon, db, money, fechaCorta, estado, hoyISO, nombreProveedor, DIAS_LARGO, mostrarVista, registrarVista,
} from './core.js?v=55';
import { avisoVencimientos } from './cuentas-calc.js?v=55';
import {
  restarDias, diasEntre, textoVariacion, resumenHoy, ultimos30, cajaPorMedio, topArticulos, resumenFiado, fiadoMasViejo,
  resumenDeuda, resumenRobots,
} from './inicio-calc.js?v=55';

const FIADO_VIEJO_DIAS = 30;   // un fiado de más de un mes se considera atrasado
const NO_CARGO = 'No se pudo cargar. Probá de nuevo en un rato.';
let carga = 0;            // al volver a entrar a la pestaña, las respuestas viejas no pisan a las nuevas
let alertas = [];

/** Trae todas las filas de una consulta paginando de a 1000 (PostgREST corta en 1000). `armar` devuelve la consulta nueva. */
async function traerTodo(armar, maxPaginas = 10) {
  const filas = [];
  for (let i = 0; i < maxPaginas; i++) {
    const { data, error } = await armar().range(i * 1000, i * 1000 + 999);
    if (error) throw error;
    filas.push(...data);
    if (data.length < 1000) break;
  }
  return filas;
}
const ok = ({ data, error }) => { if (error) throw error; return data; };

/* ── Piezas de pantalla ──────────────────────────────────────────────── */
/** Lleva a otra pestaña (las tarjetas y los botones usan esto). */
const irA = vista => () => mostrarVista(vista);

function pintarAlertas() {
  const box = $('ini-alertas');
  box.classList.toggle('hidden', !alertas.length);
  box.replaceChildren(...alertas.map(a => h('button', { class: 'ini-alerta', type: 'button', onclick: irA(a.vista) },
    icon('warning'), h('span', {}, a.texto), h('span', { class: 'ini-ver' }, 'Ver'))));
}
function alertar(texto, vista) { alertas.push({ texto, vista }); pintarAlertas(); }

/** Corre `fn` y deja lo que devuelva dentro de `el`; si falla, el aviso de siempre y el resto del Inicio sigue. */
async function bloque(el, yo, fn) {
  el.replaceChildren(h('p', { class: 'ini-cargando muted' }, 'Cargando…'));
  try {
    const nodos = await fn();
    if (yo === carga) el.replaceChildren(...[].concat(nodos).flat().filter(Boolean));
  } catch (e) {
    console.warn('[gestion] inicio:', e?.message ?? e);
    if (yo === carga) el.replaceChildren(h('p', { class: 'ini-error' }, icon('cloud_off'), NO_CARGO));
  }
}

/** Tarjeta con número grande; clickeable si tiene `vista`. `extra` va debajo (comparación chica). */
function tarjeta({ titulo, valor, vista, extra, clase = '', id }) {
  const cuerpo = [h('span', { class: 'l' }, titulo), h('span', { class: 'v num' }, valor), extra ?? null];
  return vista
    ? h('button', { class: `card stat ini-card ${clase}`, type: 'button', id, onclick: irA(vista), title: 'Tocá para ver el detalle' }, cuerpo)
    : h('div', { class: `card stat ini-card ${clase}`, id }, cuerpo);
}

/** "▲ 12% · el jueves pasado: $50.000" */
function comparacion(par, etiqueta, formato = money) {
  const t = textoVariacion(par.v);
  return h('span', { class: 'd ini-comp' },
    t ? h('b', { class: `ini-var ${par.v.tipo}` }, t) : null,
    ` ${etiqueta}: ${formato(par.anterior)}`);
}

const fila = (...c) => h('li', { class: 'ini-fila' }, ...c);
const filaVacia = texto => fila(icon('task_alt'), h('span', { class: 'muted' }, texto));

/** Tarjeta con lista (top 5) que lleva a su pestaña. */
function tarjetaLista({ titulo, resumen, filas, vista, vacio, id }) {
  return h('div', { class: 'card card-pad ini-lista', id },
    h('div', { class: 'ini-lista-top' }, h('h4', {}, titulo), h('button', { class: 'btn btn-sm', type: 'button', onclick: irA(vista) }, 'Ver todo')),
    resumen,
    filas.length ? h('ol', { class: 'ini-top' }, ...filas) : h('p', { class: 'muted' }, vacio));
}

/* ── Consultas compartidas ───────────────────────────────────────────── */
let ventas60 = null;   // libro_resumen de los últimos 60 días: lo usan "Hoy", la caja (fiado) y los 30 días
const traerVentas60 = hoy => db.rpc('libro_resumen', { p_desde: restarDias(hoy, 59), p_hasta: hoy, p_agrupar: 'day' }).then(ok);

/* ── 1. Hoy ──────────────────────────────────────────────────────────── */
async function bloqueHoy(hoy) {
  const r = resumenHoy(await ventas60, hoy);
  const dia = DIAS_LARGO[new Date(`${restarDias(hoy, 7)}T12:00:00`).getDay()];
  const que = `el ${dia} pasado`;
  const sinVentas = !r.ventas.valor && !r.cantidad.valor;
  return [
    tarjeta({ titulo: 'Vendido hoy', valor: money(r.ventas.valor), vista: 'ventas', id: 'ini-ventas', extra: comparacion(r.ventas, que) }),
    tarjeta({ titulo: 'Ganancia de hoy', valor: money(r.ganancia.valor), vista: 'libro', clase: 'good', id: 'ini-ganancia', extra: comparacion(r.ganancia, que) }),
    tarjeta({ titulo: 'Ventas hechas', valor: String(r.cantidad.valor), vista: 'ventas', id: 'ini-cantidad', extra: comparacion(r.cantidad, que, String) }),
    tarjeta({ titulo: 'Ticket promedio', valor: money(r.ticket.valor), vista: 'ventas', id: 'ini-ticket', extra: comparacion(r.ticket, que) }),
    sinVentas ? h('p', { class: 'hint ini-nota' }, 'Todavía no hubo ventas hoy. Las comparaciones son contra el día completo de la semana pasada.') : null,
  ];
}

/* ── 2. Para hacer hoy ───────────────────────────────────────────────── */
async function filaCheques(hoy) {
  const lim = restarDias(hoy, -7);
  const cheques = ok(await db.from('pagos_proveedor').select('id, proveedor, monto, cheque_fecha_cobro')
    .in('medio', ['cheque', 'echeq']).eq('cheque_estado', 'pendiente').eq('anulado', false)
    .lte('cheque_fecha_cobro', lim).order('cheque_fecha_cobro', { ascending: true }));
  if (!cheques.length) return filaVacia('Ningún cheque se cobra en los próximos 7 días.');
  const total = cheques.reduce((s, c) => s + Number(c.monto), 0);
  const primero = cheques[0];
  const yaVencio = diasEntre(primero.cheque_fecha_cobro, hoy) > 0;
  if (yaVencio) alertar(`Hay cheques que ya se pueden cobrar (${money(total)})`, 'cuentas');
  return fila(icon('payments'),
    h('span', {}, h('b', {}, `${cheques.length} ${cheques.length === 1 ? 'cheque' : 'cheques'} por ${money(total)}`),
      ` se cobran en los próximos 7 días. El más cercano es de ${nombreProveedor(primero.proveedor)}: ${yaVencio ? 'ya se puede cobrar' : `el ${fechaCorta(primero.cheque_fecha_cobro)}`}.`),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: irA('cuentas') }, 'Ver cheques'));
}

async function filaFacturas(hoy) {
  const a = avisoVencimientos(ok(await db.rpc('cc_vencimientos', { p_hoy: hoy, p_dias: 7 })), hoy);
  if (!a.vencidas.length && !a.porVencer.length) return filaVacia('No hay facturas de proveedores por vencer esta semana.');
  if (a.vencidas.length) alertar(`${a.vencidas.length} ${a.vencidas.length === 1 ? 'factura vencida' : 'facturas vencidas'} de proveedores por ${money(a.totalVencido)}`, 'cuentas');
  return fila(icon('receipt_long'),
    h('span', {},
      a.vencidas.length ? [h('b', { class: 'egreso' }, `${a.vencidas.length} vencidas por ${money(a.totalVencido)}`), a.porVencer.length ? ' y ' : '.'] : null,
      a.porVencer.length ? [h('b', {}, `${a.porVencer.length} por ${money(a.totalPorVencer)}`), ' vencen en los próximos 7 días.'] : null,
      ' Facturas de proveedores.'),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: irA('cuentas') }, 'Ver facturas'));
}

/** Clientes con saldo y desde cuándo debe cada uno (FIFO sobre sus ventas fiadas). */
async function clientesConAtraso(clientes) {
  if (!clientes.length) return [];
  const ids = clientes.map(c => c.id);
  const fiados = await traerTodo(() => db.from('ventas').select('cliente_id, total, created_at')
    .eq('medio_pago', 'cuenta_corriente').eq('anulada', false).in('cliente_id', ids).order('created_at', { ascending: false }));
  const porCliente = new Map();
  for (const f of fiados) (porCliente.get(f.cliente_id) ?? porCliente.set(f.cliente_id, []).get(f.cliente_id)).push(f);
  return clientes.map(c => ({ ...c, desde: fiadoMasViejo(porCliente.get(c.id) ?? [], c.saldo) }));
}

async function filaFiados(hoy, clientes) {
  const atrasados = (await clientesConAtraso(clientes))
    .filter(c => c.desde && diasEntre(c.desde.slice(0, 10), hoy) > FIADO_VIEJO_DIAS)
    .sort((a, b) => a.desde.localeCompare(b.desde));
  if (!atrasados.length) return filaVacia(`Nadie debe un fiado de más de ${FIADO_VIEJO_DIAS} días.`);
  const total = atrasados.reduce((s, c) => s + Number(c.saldo), 0);
  const viejo = atrasados[0];
  return fila(icon('hourglass_top'),
    h('span', {}, h('b', {}, `${atrasados.length} ${atrasados.length === 1 ? 'cliente debe' : 'clientes deben'} ${money(total)}`),
      ` de hace más de ${FIADO_VIEJO_DIAS} días. El más viejo: ${viejo.nombre}, desde el ${fechaCorta(viejo.desde)}.`),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: irA('clientes') }, 'Ver clientes'));
}

async function filaReposicion() {
  const { count, error } = await db.from('reposicion_items').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente');
  if (error) throw error;
  if (!count) return filaVacia('No hay artículos para pedir.');
  return fila(icon('local_shipping'), h('span', {}, h('b', {}, `${count} ${count === 1 ? 'artículo' : 'artículos'}`), ' para pedir a los proveedores.'),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: irA('reposicion') }, 'Ver pedido'));
}

/* ── 3. Caja del día ─────────────────────────────────────────────────── */
async function bloqueCaja(hoy) {
  const [caja, fiadoHoy] = await Promise.all([
    db.rpc('caja_del_dia', { p_fecha: hoy }).then(ok),
    // el fiado sale de lo vendido del día; si esa consulta falla, la caja se ve igual y el fiado queda sin dato
    ventas60.then(f => Number(f.find(x => String(x.periodo).slice(0, 10) === hoy)?.fiado) || 0, () => null),
  ]);
  return cajaPorMedio(caja, fiadoHoy ?? 0).map(m => tarjeta({
    titulo: m.texto, valor: m.clave === 'fiado' && fiadoHoy == null ? '—' : money(m.monto), vista: m.clave === 'fiado' ? 'clientes' : 'libro',
    clase: m.clave === 'fiado' ? 'ini-fiado' : '', id: `ini-caja-${m.clave}`,
  }));
}

/* ── 4. Últimos 30 días ──────────────────────────────────────────────── */
async function bloque30(hoy) {
  const u = ultimos30(await ventas60, hoy);
  const corta = iso => `${Number(iso.slice(8))}/${Number(iso.slice(5, 7))}`;
  const barras = u.serie.map(d => h('div', { class: 'ini-barra' + (d.fecha === hoy ? ' hoy' : ''), role: 'listitem',
    title: `${corta(d.fecha)}: ${money(d.total)}`, 'aria-label': `${corta(d.fecha)}: ${money(d.total)}`,
    style: `height:${u.max ? Math.max(d.total ? 3 : 1, Math.round((d.total / u.max) * 100)) : 1}%` }));
  return h('div', { class: 'card card-pad ini-30', id: 'ini-30' },
    h('div', { class: 'ini-30-top' },
      h('div', {}, h('span', { class: 'l' }, 'Vendido en 30 días'), h('div', { class: 'v num' }, money(u.total))),
      comparacion({ v: u.v, anterior: u.anterior }, 'los 30 días anteriores')),
    h('div', { class: 'ini-barras', role: 'list', 'aria-label': 'Ventas por día de los últimos 30 días' }, ...barras),
    h('div', { class: 'ini-ejes' }, h('span', {}, corta(u.serie[0].fecha)), h('span', {}, `Hoy ${corta(hoy)}`)),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: irA('libro') }, 'Ver el libro diario'));
}

/* ── 5. Top 5 artículos del mes ──────────────────────────────────────── */
async function bloqueArticulos(hoy) {
  const items = await traerTodo(() => db.from('venta_items')
    .select('codigo, descripcion, cantidad, precio_unit, costo_unit, ventas!inner(created_at, anulada)')
    .eq('ventas.anulada', false).gte('ventas.created_at', `${hoy.slice(0, 7)}-01T00:00:00-03:00`).order('id'));
  const top = topArticulos(items);
  return tarjetaLista({ titulo: 'Top 5 del mes (por ganancia)', vista: 'ventas', id: 'ini-articulos',
    vacio: 'Todavía no hay ventas con costo cargado este mes.',
    filas: top.map(a => h('li', {}, h('span', { class: 'ini-nombre' }, a.descripcion, h('small', { class: 'muted' }, ` · ${a.cantidad} vendidos`)), h('b', { class: 'num' }, money(a.ganancia)))) });
}

/* ── 6. Fiado ────────────────────────────────────────────────────────── */
async function bloqueFiado(clientes) {
  const f = resumenFiado(clientes);
  return tarjetaLista({ titulo: 'Los 5 que más deben', vista: 'clientes', id: 'ini-fiado-lista', vacio: 'Nadie te debe nada.',
    resumen: h('div', { class: 'ini-total' }, h('span', { class: 'v num' }, money(f.total)), h('span', { class: 'muted' }, ` a cobrar de ${f.cantidad} ${f.cantidad === 1 ? 'cliente' : 'clientes'}`)),
    filas: f.top.map(c => h('li', {}, h('span', { class: 'ini-nombre' }, c.nombre), h('b', { class: 'num' }, money(c.saldo)))) });
}

/* ── 7. Deuda con proveedores ────────────────────────────────────────── */
async function bloqueDeuda() {
  const d = resumenDeuda(ok(await db.rpc('cc_proveedores', {})));
  return tarjetaLista({ titulo: 'A los que más les debés', vista: 'cuentas', id: 'ini-deuda', vacio: 'No le debés a ningún proveedor.',
    resumen: h('div', { class: 'ini-total' }, h('span', { class: 'v num' }, money(d.total)),
      h('span', { class: 'muted' }, ' en total · '), h('b', { class: d.vencido ? 'egreso' : '' }, `${money(d.vencido)} vencido`)),
    filas: d.top.map(f => h('li', {}, h('span', { class: 'ini-nombre' }, f.nombre || nombreProveedor(f.proveedor),
      f.vencido ? h('small', { class: 'egreso' }, ` · ${money(f.vencido)} vencido`) : null), h('b', { class: 'num' }, money(f.saldo)))) });
}

/* ── 8. Precios ──────────────────────────────────────────────────────── */
async function bloquePrecios(hoy) {
  const desde = new Date(`${hoy}T00:00:00`).toISOString();   // hoy a las 0:00 hora de la compu
  const [runs, cambios] = await Promise.all([
    db.from('scraper_runs').select('distribuidor, inicio, fin, ok').gte('inicio', desde).then(ok),
    db.from('precios_distribuidor').select('id', { count: 'exact', head: true }).gte('precio_cambio_at', desde)
      .then(({ count, error }) => { if (error) throw error; return count ?? 0; }),
  ]);
  // Robots = proveedores activos que no tienen una lista cargada a mano (lista_mes)
  const r = resumenRobots(estado.proveedores.filter(p => p.activo && !p.lista_mes), runs);
  if (r.fallaron.length) alertar(`Los precios de ${r.fallaron.join(', ')} no se pudieron actualizar`, 'proveedores');
  return [
    tarjeta({ titulo: 'Proveedores con precios al día hoy', valor: `${r.actualizaron} de ${r.activos}`, vista: 'proveedores', id: 'ini-robots',
      clase: r.fallaron.length ? 'bad' : r.activos && r.actualizaron === r.activos ? 'good' : '',
      extra: h('span', { class: 'd' }, r.fallaron.length ? `Falló: ${r.fallaron.join(', ')}` : 'Se actualizan solos varias veces por día') }),
    tarjeta({ titulo: 'Precios que cambiaron hoy', valor: cambios.toLocaleString('es-AR'), vista: 'proveedores', id: 'ini-cambios',
      extra: h('span', { class: 'd' }, 'artículos con precio nuevo') }),
  ];
}

/* ── Carga ───────────────────────────────────────────────────────────── */
async function cargar() {
  const yo = ++carga, hoy = hoyISO();
  alertas = []; pintarAlertas();
  ventas60 = traerVentas60(hoy);
  ventas60.catch(() => {});   // cada bloque que la usa muestra su propio error; esto evita el aviso de "promesa sin atender"
  // Los clientes con deuda se piden una vez: los usan "fiados atrasados" y "Fiado"
  const clientes = db.from('clientes_resumen').select('id, nombre, saldo, telefono').gt('saldo', 0).order('saldo', { ascending: false }).then(ok);
  clientes.catch(() => {});
  const filas = ['ini-hacer-cheques', 'ini-hacer-facturas', 'ini-hacer-fiados', 'ini-hacer-repo'].map(id => $(id));
  await Promise.allSettled([
    bloque($('ini-hoy'), yo, () => bloqueHoy(hoy)),
    bloque(filas[0], yo, () => filaCheques(hoy)),
    bloque(filas[1], yo, () => filaFacturas(hoy)),
    bloque(filas[2], yo, async () => filaFiados(hoy, await clientes)),
    bloque(filas[3], yo, () => filaReposicion()),
    bloque($('ini-caja'), yo, () => bloqueCaja(hoy)),
    bloque($('ini-30dias'), yo, () => bloque30(hoy)),
    bloque($('ini-articulos-box'), yo, () => bloqueArticulos(hoy)),
    bloque($('ini-fiado-box'), yo, async () => bloqueFiado(await clientes)),
    bloque($('ini-deuda-box'), yo, () => bloqueDeuda()),
    bloque($('ini-precios'), yo, () => bloquePrecios(hoy)),
  ]);
}

export function iniciarInicio() {
  registrarVista('inicio', cargar);
}
