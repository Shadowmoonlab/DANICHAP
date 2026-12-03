// gestion/cuentas.js — Cuentas corrientes de proveedores: cuánto se le debe a cada uno, qué está vencido,
// pagos (enteros o en parte, aplicados a remitos), notas de crédito/débito y resumen por WhatsApp.
// Los saldos los calcula la base: cc_proveedores / cc_movimientos (docs/gestion-v18.sql). Lo que dice cada proveedor
// (resumenes_proveedor, docs/gestion-v19.sql, lo leen los robots scrapers/resumen-*.mjs) se compara en el detalle.
import {
  $, h, icon, vacio, db, toast, money, fechaCorta, hoyISO, openModal, closeModal, confirmar, registrarVista, unaVez,
  errorAmigable, estado, linkWhatsApp, proveedor, mostrarVista,
} from './core.js?v=61';
import { numeroAR } from './texto.js?v=61';
import {
  repartirPago, planPago, ordenarCuentas, totalAdeudado, diasVencido, textoResumen, compararResumen, tituloMovimiento,
  sinCargar, plazoSugerido, mismoNumero, importeDoc, compraPorTotal, compraDesdeResumen, notaDesdeResumen,
  porCuenta, leerPcts, pctEfectivo, descuentoPronto, baseDescuento, resumenDesdeLectura, avisoVencimientos, ordenarCheques, descuentosDe, leerDescuentos, coincideProveedor, visibleCuenta,
  tableroDeuda, chequesPorCobrar, diferenciaResumenes,
} from './cuentas-calc.js?v=61';

const MEDIOS = { efectivo: 'Efectivo', transferencia: 'Transferencia', cheque: 'Cheque', echeq: 'Echeq' };
const TRAMOS = [['vencido_30', 'vencido 1 a 30 días', 'chip-amber'], ['vencido_60', 'vencido 31 a 60 días', 'chip-vencido'],
  ['vencido_mas', 'vencido hace más de 60 días', 'chip-vencido']];
const cc = { filas: [], actual: null, movimientos: [], verAnulados: false, vencimientos: null, tablero: {}, busqueda: '', elegidos: new Set() };
const centavos2 = v => Math.round(Number(v || 0) * 100);
const EMISORES = { propio: 'Propio', tercero: 'De un tercero' };
const AVISO_V23 = 'Falta correr docs/gestion-v23.sql en Supabase.';
const faltaV23 = error => /cc_vencimientos|marcar_cheque|cheque_|descuentos|resumenes_proveedor/.test(error?.message ?? '')
  && /find|exist|schema cache|policy|permission/i.test(error.message);

/** Error de la base en palabras de Daniel: los avisos de las funciones (raise exception) ya vienen en castellano. */
const mensaje = (error, queNoSeHizo) => (error?.code === 'P0001' ? `${queNoSeHizo}: ${error.message}` : errorAmigable(error, queNoSeHizo));
const faltaSql = error => /cc_proveedores|cc_movimientos|pagos_proveedor/.test(error?.message ?? '') && /find|exist|schema cache/i.test(error.message);
const AVISO_SQL = 'Falta activar las cuentas corrientes en la base (docs/gestion-v18.sql).';

/* ── Tablero de proveedores: arriba de la lista ───────────────────────── */
// Cheques pendientes y últimos resúmenes de los proveedores; si alguna consulta falla, esa tarjeta muestra "—" (el resto sigue)
async function traerTablero() {
  const [ch, rs] = await Promise.all([
    db.from('pagos_proveedor').select('monto, medio, anulado, cheque_estado, cheque_fecha_cobro').in('medio', ['cheque', 'echeq']).eq('cheque_estado', 'pendiente').eq('anulado', false),
    db.from('resumenes_proveedor').select('proveedor, fecha_lectura, saldo_segun_proveedor').order('fecha_lectura', { ascending: false }).limit(1000)]);
  if (ch.error) console.warn('[gestion] cheques del tablero:', ch.error.message);
  if (rs.error) console.warn('[gestion] resúmenes del tablero:', rs.error.message);
  return { cheques: ch.error ? null : ch.data, resumenes: rs.error ? null : rs.data };
}

function tablero() {
  const d = tableroDeuda(cc.filas);
  const venc = cc.vencimientos?.error ? null : avisoVencimientos(cc.vencimientos?.filas, hoyISO());
  const ch = cc.tablero.cheques ? chequesPorCobrar(cc.tablero.cheques, hoyISO()) : null;
  const dif = cc.tablero.resumenes ? diferenciaResumenes(cc.filas, cc.tablero.resumenes) : null;
  const tarjeta = (id, titulo, valor, extra, clase = '') => h('div', { class: `card stat cc-dash-card ${clase}`, id },
    h('div', { class: 'l' }, titulo), h('div', { class: 'v num' }, valor), extra ? h('span', { class: 'd' }, extra) : null);
  const top = d.top.map(f => h('li', {}, h('button', { class: 'cc-dash-top-fila', type: 'button', 'data-proveedor': f.proveedor, onclick: () => verDetalle(f) },
    h('span', { class: 'cc-dash-nombre' }, f.nombre), h('b', { class: 'num' }, money(f.saldo)))));
  return h('div', { class: 'cc-dash', id: 'cc-dash' },
    h('div', { class: 'cc-dash-grid' },
      h('div', { class: 'card stat cc-dash-card' }, h('div', { class: 'l' }, 'Total que se debe'), h('div', { class: 'v num', id: 'cc-adeudado' }, money(d.total))),
      tarjeta('cc-dash-vencido', 'Vencido', money(d.vencido), d.vencido > 0 ? 'ya pasó el plazo de pago' : 'nada vencido', d.vencido > 0 ? 'bad' : 'good'),
      tarjeta('cc-dash-7dias', 'Vence en 7 días', venc ? money(venc.totalPorVencer) : '—', venc ? `${venc.porVencer.length} ${venc.porVencer.length === 1 ? 'factura' : 'facturas'}` : 'sin datos de vencimientos'),
      tarjeta('cc-dash-cheques', 'Cheques por cobrar en 7 días', ch ? money(ch.total) : '—', ch ? `${ch.cantidad} ${ch.cantidad === 1 ? 'cheque' : 'cheques'}` : 'sin datos de cheques'),
      tarjeta('cc-dash-dif', 'Diferencia con los resúmenes', dif?.conResumen ? money(dif.diferencia) : '—',
        !dif ? 'sin datos de resúmenes' : !dif.conResumen ? 'ningún proveedor tiene resumen' : `${dif.conResumen} ${dif.conResumen === 1 ? 'proveedor con resumen' : 'proveedores con resumen'}, ${dif.conDiferencia} con diferencia`,
        dif?.conDiferencia ? 'bad' : '')),
    h('div', { class: 'card card-pad cc-dash-lista', id: 'cc-dash-top' }, h('h4', {}, 'A los que más les debés'),
      top.length ? h('ol', { class: 'cc-dash-top' }, ...top) : h('p', { class: 'hint' }, 'No le debés nada a ningún proveedor.')));
}

/* ── Lista: lo que se le debe a cada proveedor ───────────────────────── */
async function cargar() {
  const [{ data, error }, vencimientos, tablero] = await Promise.all([db.rpc('cc_proveedores', {}), traerVencimientos(), traerTablero()]);
  cc.vencimientos = vencimientos; cc.tablero = tablero;
  if (error) {
    $('cc-total').replaceChildren();
    $('cc-lista').replaceChildren(vacio('error', faltaSql(error) ? AVISO_SQL : errorAmigable(error, 'No se pudieron traer las cuentas')));
    return;
  }
  cc.filas = ordenarCuentas(data || []);
  if (cc.actual) {
    const fila = cc.filas.find(f => f.proveedor === cc.actual);
    if (fila) return verDetalle(fila);
  }
  pintarLista();
}

const tramos = f => TRAMOS.filter(([k]) => Number(f[k]) > 0)
  .map(([k, texto, clase]) => h('span', { class: `chip ${clase}` }, `${money(f[k])} ${texto}`));

function pintarLista() {
  cc.actual = null;
  $('cc-detalle').classList.add('hidden');
  $('cc-lista').classList.remove('hidden');
  for (const k of cc.elegidos) if (!cc.filas.some(f => f.proveedor === k)) cc.elegidos.delete(k);   // proveedor que ya no está
  const conSaldo = cc.filas.filter(f => Number(f.saldo) !== 0);
  const sinSaldo = cc.filas.filter(f => Number(f.saldo) === 0);
  $('cc-total').replaceChildren(tablero());

  const fila = f => h('button', { class: 'cc-fila card', 'data-proveedor': f.proveedor, onclick: () => verDetalle(f) },
    h('div', { class: 'cc-fila-top' },
      h('b', { class: 'cc-nombre' }, f.nombre),
      h('span', { class: `cc-saldo num ${Number(f.saldo) < 0 ? 'ganancia' : ''}` }, Number(f.saldo) < 0 ? `${money(-f.saldo)} a favor` : money(f.saldo))),
    h('div', { class: 'cc-fila-info' },
      ...tramos(f),
      Number(f.al_dia) > 0 ? h('span', { class: 'chip chip-gray' }, `${money(f.al_dia)} al día`) : null,
      f.impago_desde ? h('span', { class: 'muted' }, `remito impago más viejo: ${fechaCorta(f.impago_desde)}`) : null));

  // Buscador: filtra al instante, también dentro de "Proveedores sin deuda" (se abre solo mientras se busca)
  const sinResultados = h('p', { class: 'hint hidden', id: 'cc-buscar-nada' }, 'No hay proveedores con ese nombre.');
  const buscar = h('input', { class: 'input', type: 'search', id: 'cc-buscar', value: cc.busqueda, placeholder: 'Buscar proveedor. Ej: Bo',
    'aria-label': 'Buscar proveedor', autocomplete: 'off', oninput: e => { cc.busqueda = e.target.value; filtrarLista(); } });
  // Chips como en Buscar y vender (clases pos-filtros / filtro): "Todos" + cada proveedor, se pueden elegir varios
  const chips = h('div', { class: 'pos-filtros', id: 'cc-filtros', role: 'toolbar', 'aria-label': 'Elegir qué proveedores ver (uno o varios)' });
  const pintarChips = () => {
    const chip = (k, texto) => h('button', { class: 'filtro' + (k == null ? !cc.elegidos.size : cc.elegidos.has(k) ? ' on' : ''),
      'aria-pressed': String(k == null ? !cc.elegidos.size : cc.elegidos.has(k)), 'data-chip': k ?? 'todos',
      title: k == null ? 'Ver todos los proveedores' : cc.elegidos.has(k) ? 'Tocá de nuevo para sacarlo' : 'Tocá para ver solo este (podés elegir varios)',
      onclick: () => { if (k == null) cc.elegidos.clear(); else if (!cc.elegidos.delete(k)) cc.elegidos.add(k); pintarChips(); filtrarLista(); } },
    k != null && cc.elegidos.has(k) ? icon('check') : null, texto);
    chips.replaceChildren(chip(null, 'Todos'), ...cc.filas.map(f => chip(f.proveedor, f.nombre)));
  };
  const filtrarLista = () => {
    let visibles = 0;
    for (const el of $('cc-lista').querySelectorAll('.cc-fila')) {
      const ve = visibleCuenta(cc.filas.find(f => f.proveedor === el.dataset.proveedor), cc.busqueda, cc.elegidos);
      el.classList.toggle('hidden', !ve);
      visibles += ve;
    }
    const sin = $('cc-lista').querySelector('.cc-sin-saldo');
    if (sin && (cc.busqueda.trim() || cc.elegidos.size)) sin.open = true;
    sinResultados.classList.toggle('hidden', visibles > 0);
    // la búsqueda también esconde los chips que no coinciden
    for (const el of chips.querySelectorAll('[data-chip]')) {
      const f = cc.filas.find(x => x.proveedor === el.dataset.chip);
      el.classList.toggle('hidden', Boolean(f) && !coincideProveedor(f, cc.busqueda));
    }
  };

  // filter(Boolean): replaceChildren escribe "null" si un bloque no va
  $('cc-lista').replaceChildren(...[
    h('div', { class: 'cc-acciones' }, h('button', { class: 'btn', id: 'cc-cheques', onclick: verCheques }, icon('money'), 'Libro de cheques')),
    bloqueVencimientos(),
    cc.filas.length ? h('div', { class: 'field cc-buscar', role: 'search' }, buscar) : null,
    cc.filas.length ? chips : null,
    sinResultados,
    conSaldo.length ? h('div', { class: 'cc-filas' }, ...conSaldo.map(fila))
      : vacio('task_alt', 'No le debés nada a ningún proveedor. Las compras que cargues en Recepción aparecen acá solas.'),
    sinSaldo.length ? h('details', { class: 'cc-sin-saldo' },
      h('summary', {}, `Proveedores sin deuda (${sinSaldo.length})`),
      h('div', { class: 'cc-filas' }, ...sinSaldo.map(fila))) : null].filter(Boolean));
  pintarChips();
  if (cc.busqueda || cc.elegidos.size) filtrarLista();
}

/* ── Detalle de un proveedor ─────────────────────────────────────────── */
async function verDetalle(f) {
  cc.actual = f.proveedor;
  const [{ data, error }, resumen] = await Promise.all([
    db.rpc('cc_movimientos', { p_proveedor: f.proveedor }),
    ultimoResumen(f.proveedor),
  ]);
  if (error) return toast(mensaje(error, 'No se pudieron traer los movimientos'), 'error');
  // Con resumen del proveedor: qué comprobantes suyos no están cargados (si falla la consulta se avisa en el bloque)
  let faltan = null;
  if (resumen) {
    try { faltan = sinCargar({ docs: resumen.detalle, ...(await sistemaDe(f.proveedor, resumen.detalle)) }); }
    catch (e) { console.warn('[gestion] facturas sin cargar:', e?.message); faltan = { error: e }; }
  }
  if (cc.actual !== f.proveedor) return;   // tocó otro mientras cargaba
  cc.movimientos = data || [];
  $('cc-lista').classList.add('hidden');
  $('cc-total').replaceChildren();
  const det = $('cc-detalle');
  det.classList.remove('hidden');

  const impagos = remitosImpagos();
  const texto = textoResumen({ negocio: estado.config.nombre_negocio || 'DANICHAP', proveedor: f.nombre, saldo: Number(f.saldo), hoy: hoyISO(),
    remitos: impagos });
  const saldo = Number(f.saldo);
  const sugerido = plazoSugerido(resumen?.detalle);
  // filter(Boolean): replaceChildren escribe "null" si el bloque del resumen o el botón de anulados no van
  det.replaceChildren(...[
    h('button', { class: 'btn btn-sm cc-volver', onclick: () => { cc.actual = null; cargar(); } }, icon('arrow_back'), 'Todos los proveedores'),
    h('div', { class: 'card card-pad cc-cabecera' },
      h('div', { class: 'cc-cab-top' },
        h('h3', {}, f.nombre),
        h('div', { class: 'cc-cab-saldo' },
          h('span', { class: 'label' }, saldo < 0 ? 'Saldo a favor tuyo' : 'Le debés'),
          h('span', { class: `cc-saldo-grande num ${saldo < 0 ? 'ganancia' : ''}`, id: 'cc-saldo' }, money(Math.abs(saldo))))),
      h('div', { class: 'cc-fila-info' },
        ...tramos(f),
        Number(f.al_dia) > 0 ? h('span', { class: 'chip chip-gray' }, `${money(f.al_dia)} al día`) : null,
        Number(f.a_cuenta) > 0 ? h('span', { class: 'chip chip-stock', title: 'Pagos que no se aplicaron a ningún remito: igual descuentan del saldo' }, `${money(f.a_cuenta)} pagado a cuenta`) : null),
      h('div', { class: 'cc-plazo' },
        icon('event'),
        h('span', {}, f.plazo_dias == null ? 'Sin plazo de pago (nunca figura vencido)' : `Plazo de pago: ${f.plazo_dias} días`),
        h('button', { class: 'btn btn-sm', id: 'cc-plazo', onclick: () => editarPlazo(f) }, icon('edit'), 'Cambiar plazo'),
        sugerido != null && sugerido !== f.plazo_dias ? h('span', { class: 'cc-plazo-sugerido', id: 'cc-plazo-sugerido' },
          `Según su resumen, el plazo es ${sugerido} días`,
          h('button', { class: 'btn btn-sm btn-primary', id: 'cc-plazo-aplicar', onclick: unaVez(() => guardarPlazo(f, sugerido)) }, icon('check'), 'Aplicar')) : null),
      // Llega con docs/gestion-v23.sql: sin la columna no se muestra
      'descuentos' in (proveedor(f.proveedor) ?? {}) ? h('div', { class: 'cc-descuentos' },
        icon('sell'),
        h('span', { id: 'cc-descuento-texto' }, textoDescuentos(proveedor(f.proveedor))),
        h('button', { class: 'btn btn-sm', id: 'cc-descuento', onclick: () => editarDescuento(f) }, icon('edit'), 'Cambiar descuentos')) : null,
      h('div', { class: 'cc-acciones' },
        h('button', { class: 'btn btn-green btn-lg', id: 'cc-pagar', onclick: () => registrarPago(f) }, icon('payments'), 'Registrar pago'),
        h('button', { class: 'btn btn-lg', id: 'cc-nota', onclick: () => registrarNota(f) }, icon('receipt'), 'Nota de crédito / débito'),
        h('button', { class: 'btn btn-lg', id: 'cc-factura-total', onclick: () => facturaPorTotal(f) }, icon('post_add'), 'Agregar factura por total'),
        h('a', { class: 'btn btn-lg', id: 'cc-whatsapp', href: linkWhatsApp(proveedor(f.proveedor)?.whatsapp, texto), target: '_blank', rel: 'noopener' },
          icon('chat'), 'Resumen por WhatsApp'),
        h('button', { class: 'btn btn-lg', id: 'cc-resumen-pdf', onclick: () => cargarResumenPdf(f) }, icon('upload_file'), 'Cargar resumen (PDF)'),
        h('button', { class: 'btn btn-lg', id: 'cc-imprimir', onclick: () => imprimirEstado(f) }, icon('print'), 'Imprimir'))),
    bloqueResumen(resumen, saldo, impagos),
    resumen ? bloqueSinCargar(f, resumen, faltan) : null,
    h('h3', { class: 'sub-title' }, 'Movimientos'),
    h('div', { class: 'card tbl-wrap' }, h('table', { class: 'tbl cc-tbl' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Fecha'), h('th', {}, 'Qué'), h('th', { class: 'right' }, 'Importe'), h('th', { class: 'right' }, 'Saldo'))),
      h('tbody', { id: 'cc-movs' }, ...filasMovimientos()))),
    botonAnulados()].filter(Boolean));
}

/* ── Lo que dice el proveedor (último resumen leído por los robots) ──── */
// Sin la tabla (falta docs/gestion-v19.sql) o sin resúmenes de este proveedor: no se muestra nada
async function ultimoResumen(prov) {
  const { data, error } = await db.from('resumenes_proveedor').select('fecha_lectura, saldo_segun_proveedor, detalle, datos')
    .eq('proveedor', prov).order('fecha_lectura', { ascending: false }).limit(1);
  return error ? null : data?.[0] ?? null;
}

/**
 * Distrisuper tiene dos cuentas (principal y DS): cada una con su lista y subtotal, y el total al final.
 * Si el proveedor no separa cuentas, la lista de siempre.
 */
function porCuentas(docs, lista, importe) {
  const cuentas = porCuenta(docs, importe);
  if (!cuentas) return [lista(docs)];
  const total = cuentas.reduce((s, c) => s + c.subtotal, 0);
  return [...cuentas.flatMap(c => [
    h('p', { class: 'cc-sc-sub cc-cuenta', 'data-cuenta': c.cuenta ?? '' }, h('b', {}, c.nombre), ' · subtotal ', h('b', { class: 'num' }, money(c.subtotal))),
    lista(c.docs)]),
  h('p', { class: 'cc-sc-sub cc-cuenta-total' }, 'Total: ', h('b', { class: 'num' }, money(total)))];
}

/** Saldo del proveedor por cuenta (Distrisuper: Principal / DS), sumando todo el resumen por condición. Otros proveedores: nada. */
function saldoPorCuenta(detalle) {
  const cuentas = porCuenta(detalle);
  if (!cuentas) return null;
  const total = cuentas.reduce((s, c) => s + c.subtotal, 0);
  return h('p', { class: 'cc-resumen-saldos num', id: 'cc-resumen-cuentas' }, 'Saldo según el proveedor por cuenta: ',
    ...cuentas.flatMap(c => [`${c.nombre} ${money(c.subtotal)}`, ' · ']), h('b', {}, `Total ${money(total)}`));
}

function bloqueResumen(r, saldoSistema, impagos) {
  if (!r) return null;
  const cmp = compararResumen({ saldoProveedor: Number(r.saldo_segun_proveedor), saldoSistema, docsProveedor: r.detalle, remitosSistema: impagos });
  const dif = cmp.diferencia;
  const explicacion = cmp.coinciden ? 'Coinciden: el proveedor dice lo mismo que tu sistema.'
    : dif > 0 ? `El proveedor dice que le debés ${money(dif)} más de lo que figura en tu sistema.`
      : `El proveedor dice que le debés ${money(-dif)} menos de lo que figura en tu sistema.`;
  const nombre = d => d.comprobante || 'Comprobante sin número';
  return h('div', { class: 'card card-pad cc-resumen', id: 'cc-resumen' },
    h('div', { class: 'cc-resumen-top' }, icon('fact_check'), h('b', {}, 'Resumen del proveedor'),
      h('span', { class: 'muted' }, `${r.datos?.origen === 'pdf' ? 'cargado de un PDF' : 'leído'} el ${fechaCorta(r.fecha_lectura)}`)),
    h('p', { class: 'cc-resumen-saldos num', id: 'cc-resumen-saldos' },
      `Según el proveedor ${money(r.saldo_segun_proveedor)} · Según tu sistema ${money(saldoSistema)} · Diferencia ${money(Math.abs(dif))}`),
    saldoPorCuenta(r.detalle),
    h('p', { class: cmp.coinciden ? 'cc-resumen-ok' : 'egreso' }, explicacion),
    cmp.docs.length ? h('details', { class: 'cc-resumen-docs', open: !cmp.coinciden || null },
      h('summary', {}, `Impagos según el proveedor (${cmp.docs.length})`),
      ...porCuentas(cmp.docs, docs => h('ul', { class: 'cc-resumen-lista' }, ...docs.map(d => h('li', {},
        h('span', {}, nombre(d), d.fecha ? h('span', { class: 'muted' }, ` · ${fechaCorta(d.fecha)}`) : null),
        h('b', { class: `num ${Number(d.saldo) < 0 ? 'ganancia' : ''}` }, Number(d.saldo) < 0 ? `${money(-d.saldo)} a favor` : money(d.saldo)),
        d.enSistema ? null : h('span', { class: 'chip chip-amber' }, Number(d.saldo) < 0 ? 'no está cargada' : 'no figura impago en tu sistema')))))) : null,
    cmp.soloSistema.length ? h('details', { class: 'cc-resumen-docs' },
      h('summary', {}, `Impagos en tu sistema que el proveedor no tiene pendientes (${cmp.soloSistema.length})`),
      h('ul', { class: 'cc-resumen-lista' }, ...cmp.soloSistema.map(x => h('li', {},
        h('span', {}, x.nro_comprobante ? `Nº ${x.nro_comprobante}` : 'Compra sin número', h('span', { class: 'muted' }, ` · ${fechaCorta(x.fecha)}`)),
        h('b', { class: 'num' }, money(x.pendiente)))))) : null);
}

/* ── Lo que el proveedor tiene y el sistema no (facturas y notas de crédito del último resumen) ── */
/**
 * Compras del proveedor y sus notas de crédito vigentes: con eso se ve qué falta cargar. Si falla, tira el error.
 * Con docs (los del resumen) se traen solo las de 60 días antes del comprobante más viejo en adelante: la base devuelve
 * hasta 1000 filas por consulta y un proveedor de años de compras se cortaba (y lo viejo parecía sin cargar).
 */
async function sistemaDe(prov, docs = []) {
  const fechas = (Array.isArray(docs) ? docs : []).map(d => d?.fecha).filter(x => /^\d{4}-\d{2}-\d{2}/.test(String(x ?? ''))).sort();
  const desde = fechas.length ? new Date(new Date(`${String(fechas[0]).slice(0, 10)}T12:00:00`).getTime() - 60 * 864e5).toISOString().slice(0, 10) : null;
  let compras = db.from('recepciones').select('id, nro_comprobante, fecha, total').eq('proveedor', prov);
  let notas = db.from('notas_proveedor').select('id, motivo, fecha, monto').eq('proveedor', prov).eq('tipo', 'credito').eq('anulado', false);
  if (desde) { compras = compras.or(`fecha.gte.${desde},fecha.is.null`); notas = notas.gte('fecha', desde); }
  [compras, notas] = await Promise.all([compras, notas]);
  if (compras.error || notas.error) throw compras.error || notas.error;
  return { compras: compras.data || [], notas: notas.data || [] };
}

const nombreDoc = d => d.comprobante || d.numero || 'Comprobante sin número';

function bloqueSinCargar(f, r, faltan) {
  const marco = (...hijos) => h('div', { class: 'card card-pad cc-resumen cc-sin-cargar', id: 'cc-sin-cargar' }, ...hijos);
  if (!faltan || faltan.error) {
    return marco(h('p', { class: 'egreso' }, 'No se pudo revisar qué facturas del resumen te faltan cargar. Volvé a entrar en un rato.'));
  }
  const { facturas, notas, descartados } = faltan;
  const ilegibles = descartados ? h('p', { class: 'egreso', id: 'cc-sc-ilegibles' },
    `${descartados} ${descartados === 1 ? 'comprobante del resumen no se pudo leer (no trae el importe)' : 'comprobantes del resumen no se pudieron leer (no traen el importe)'}: revisalos en la página del proveedor.`) : null;
  if (!facturas.length && !notas.length) {
    return marco(ilegibles ?? h('p', { class: 'cc-resumen-ok', id: 'cc-sin-cargar-ok' }, icon('task_alt'), ' Todas las facturas impagas del resumen ya están cargadas en tu sistema.'));
  }
  const totalFacturas = facturas.reduce((s, d) => s + importeDoc(d), 0);
  const fila = (d, boton) => {
    const usado = importeDoc(d) - Math.abs(Number(d.saldo));   // factura con un pago parcial, o nota ya usada en parte
    const nota = Number(d.saldo) < 0;
    return h('li', { class: 'cc-sc-fila' },
      h('span', { class: 'cc-sc-nombre' }, h('b', {}, nombreDoc(d)), d.fecha ? h('span', { class: 'muted' }, ` · ${fechaCorta(d.fecha)}`) : null,
        usado >= 1 ? h('span', { class: 'cc-sc-pagado muted' }, nota
          ? `El proveedor dice que ya se usaron ${money(usado)} de esta nota: queda a favor ${money(-d.saldo)}.`
          : `El proveedor dice que ya le pagaste ${money(usado)}: cargalo con Registrar pago.`) : null,
        d.fecha ? null : h('span', { class: 'cc-sc-pagado egreso' }, 'El resumen no trae la fecha: se carga con la de hoy.')),
      h('b', { class: `num ${Number(d.saldo) < 0 ? 'ganancia' : ''}` }, money(importeDoc(d))),
      boton);
  };
  return marco(
    h('div', { class: 'cc-resumen-top' }, icon('playlist_add'), h('b', {}, `Facturas que ${f.nombre} tiene y vos no cargaste`)),
    h('p', { class: 'hint cc-hint' }, `Están en el resumen del proveedor (leído el ${fechaCorta(r.fecha_lectura)}) y no en tu sistema. `
      + 'Al cargarlas suman a lo que le debés, con el número, la fecha y el total con IVA de la factura. No tocan el stock.'),
    ilegibles,
    facturas.length ? h('div', { id: 'cc-sc-facturas' }, ...porCuentas(facturas, docs => h('ul', { class: 'cc-resumen-lista' }, ...docs.map(d => fila(d,
      h('button', { class: 'btn btn-sm btn-primary cc-sc-cargar', onclick: () => cargarDelResumen(f, r, [d], 'factura') }, icon('add'), 'Cargar como compra')))), importeDoc)) : null,
    facturas.length > 1 ? h('button', { class: 'btn btn-green', id: 'cc-sc-todas', onclick: () => cargarDelResumen(f, r, facturas, 'factura') },
      icon('done_all'), `Cargar todas (${facturas.length} facturas, ${money(totalFacturas)})`) : null,
    notas.length ? h('p', { class: 'cc-sc-sub' }, h('b', {}, `Notas de crédito que ${f.nombre} tiene y vos no cargaste`)) : null,
    notas.length ? h('ul', { class: 'cc-resumen-lista', id: 'cc-sc-notas' }, ...notas.map(d => fila(d,
      h('button', { class: 'btn btn-sm cc-sc-nota', onclick: () => cargarDelResumen(f, r, [d], 'nota') }, icon('add'), 'Cargar como nota de crédito')))) : null);
}

/**
 * Carga comprobantes del resumen: facturas como compra (confirmar_recepcion, renglón que no toca el stock) o notas de crédito
 * (registrar_nota_proveedor). Antes de guardar se vuelve a mirar la base: lo que ya se cargó (otra pestaña, otro clic) no se repite.
 */
const cargarDelResumen = unaVez(async (f, r, elegidos, tipo) => {
  const factura = tipo === 'factura';
  const total = elegidos.reduce((s, d) => s + importeDoc(d), 0);
  const que = elegidos.length > 1 ? `${elegidos.length} facturas por ${money(total)} en total`
    : `${factura ? 'la factura' : 'la nota de crédito'} ${nombreDoc(elegidos[0])}${elegidos[0].fecha ? ` del ${fechaCorta(elegidos[0].fecha)}` : ''} por ${money(total)}`;
  const efecto = factura ? 'Suman a lo que le debés. No tocan el stock.' : 'Baja lo que le debés.';
  if (!(await confirmar(factura ? 'Cargar como compra' : 'Cargar nota de crédito', `Se carga ${que} en la cuenta de ${f.nombre}. ${efecto} ¿Confirmás?`,
    { ok: 'Sí, cargar' }))) return;

  let siguen;
  try {
    const pendientes = sinCargar({ docs: r.detalle, ...(await sistemaDe(f.proveedor, r.detalle)) });
    siguen = new Set(factura ? pendientes.facturas : pendientes.notas);
  } catch (e) {
    toast(errorAmigable(e, 'No se cargó: no se pudo revisar si ya estaba cargada'), 'error');
    return;
  }
  const hoy = hoyISO();
  const aCargar = elegidos.filter(x => siguen.has(x));
  let cargadas = 0, error = null, fallo = null;
  const yaEstaban = elegidos.length - aCargar.length, repetidos = [];
  for (const d of aCargar) {
    const res = factura ? await db.rpc('confirmar_recepcion', { p: compraDesdeResumen(d, f.proveedor, hoy) })
      : await db.rpc('registrar_nota_proveedor', { p: notaDesdeResumen(d, f.proveedor, hoy) });
    if (!res.error) cargadas++;
    // Ya hay otra compra con ese mismo número (la base no deja repetirlo): no se cargó, se avisa cuál
    else if (/ya fue cargado|uq_recepcion_comprobante/.test(res.error.message ?? '')) repetidos.push(nombreDoc(d));
    else { error = res.error; fallo = d; break; }
  }
  const palabra = (k, uno, varios) => `${k} ${k === 1 ? uno : varios}`;
  const partes = [cargadas ? `${palabra(cargadas, factura ? 'factura cargada' : 'nota cargada', factura ? 'facturas cargadas' : 'notas cargadas')}` : null,
    yaEstaban ? `${palabra(yaEstaban, 'ya estaba cargada', 'ya estaban cargadas')} (no se repitió)` : null,
    repetidos.length ? `no se cargó ${repetidos.join(', ')}: ya hay otra compra con ese número` : null].filter(Boolean);
  if (error) {
    const quedan = aCargar.length - cargadas - repetidos.length;
    toast(`${partes.length ? `${partes.join(' · ')}. ` : ''}${mensaje(error, `No se cargó ${nombreDoc(fallo)}`)}`
      + `${quedan > 1 ? ` Quedan ${quedan} sin cargar: probá de nuevo.` : ''}`, 'error');
  } else toast(partes.join(' · ') || 'No había nada para cargar', repetidos.length ? 'error' : 'success');
  cargar();
});

// Lo anulado queda guardado pero escondido: si no, la lista se llena de renglones tachados
function botonAnulados() {
  const n = cc.movimientos.filter(m => m.anulado).length;
  if (!n) return null;
  const b = h('button', { class: 'btn btn-sm cc-ver-anulados', id: 'cc-ver-anulados', 'aria-pressed': String(cc.verAnulados) });
  const pintar = () => { b.replaceChildren(icon(cc.verAnulados ? 'visibility_off' : 'visibility'), cc.verAnulados ? 'Ocultar anulados' : `Ver anulados (${n})`); };
  b.addEventListener('click', () => {
    cc.verAnulados = !cc.verAnulados;
    b.setAttribute('aria-pressed', String(cc.verAnulados));
    $('cc-movs').replaceChildren(...filasMovimientos());
    pintar();
  });
  pintar();
  return b;
}

const remitosImpagos = () => cc.movimientos.filter(m => m.tipo === 'compra' && Number(m.pendiente) > 0)
  .map(m => ({ id: m.ref_id, fecha: m.fecha, pendiente: Number(m.pendiente), nro_comprobante: m.detalle.startsWith('Remito Nº ') ? m.detalle.slice(10) : null }));

function filasMovimientos() {
  if (!cc.movimientos.length) {
    return [h('tr', {}, h('td', { colspan: 4 }, vacio('receipt_long', 'Todavía no hay compras ni pagos con este proveedor. Las compras se cargan en Recepción.')))];
  }
  const hoy = hoyISO();
  const visibles = cc.movimientos.filter(m => cc.verAnulados || !m.anulado);
  // Todo anulado y escondido: sin esto quedaba la tabla vacía, sin explicación
  if (!visibles.length) return [h('tr', {}, h('td', { colspan: 4 }, vacio('receipt_long', 'No hay movimientos vigentes. Lo anulado está escondido: tocá "Ver anulados".')))];
  return visibles.map(m => {
    const resta = Number(m.haber) > 0;
    const info = [];
    if (m.tipo === 'compra') {
      const pend = Number(m.pendiente);
      const dias = diasVencido(m.vence, hoy);
      if (pend <= 0) info.push(h('span', { class: 'chip chip-stock' }, 'pagado'));
      else {
        if (pend < Number(m.debe)) info.push(h('span', { class: 'chip chip-gray' }, `falta pagar ${money(pend)}`));
        if (dias != null) info.push(h('span', { class: dias > 0 ? 'egreso' : 'muted' }, dias > 0 ? `vencido hace ${dias} ${dias === 1 ? 'día' : 'días'}` : `vence ${fechaCorta(m.vence)}`));
      }
    } else if (m.tipo === 'pago') {
      info.push(h('span', { class: 'muted' }, MEDIOS[m.medio] || m.medio));
      if (m.cheque_fecha_cobro) info.push(h('span', { class: 'muted' }, `se cobra el ${fechaCorta(m.cheque_fecha_cobro)}`));
      if (m.aplicado_a) info.push(h('span', { class: 'muted' }, `pagó ${m.aplicado_a}`));
      const aCuenta = Number(m.haber) - Number(m.aplicado);
      if (aCuenta > 0 && !m.anulado) info.push(h('span', { class: 'chip chip-stock' }, `${money(aCuenta)} a cuenta`));
    }
    const { titulo, detalle } = tituloMovimiento(m);   // las compras y pagos de la planilla importada son notas
    const anulable = (m.tipo === 'pago' || m.tipo.startsWith('nota_')) && !m.anulado;
    return h('tr', { class: [m.anulado ? 'anulada' : '', `cc-${m.tipo}`].join(' ').trim() },
      h('td', { class: 'num' }, fechaCorta(m.fecha)),
      h('td', {}, h('b', {}, titulo), detalle ? ` · ${detalle}` : null,
        m.anulado ? h('span', { class: 'muted' }, ' · anulado') : null,
        info.length ? h('div', { class: 'cc-mov-info' }, ...info) : null,
        // El botón va en la misma celda: en el celular una columna aparte quedaba afuera de la pantalla
        anulable ? h('button', { class: 'btn btn-sm btn-red cc-anular', title: `Anular ${titulo.toLowerCase()}`,
          onclick: () => anular(m, titulo) }, icon('block'), 'Anular') : null),
      h('td', { class: `right num cc-importe ${resta ? 'ganancia' : ''}` }, resta ? `− ${money(m.haber)}` : money(m.debe)),
      h('td', { class: 'right num cc-importe' }, money(m.saldo)));
  });
}

async function anular(m, titulo) {
  const importe = money(Number(m.haber) || Number(m.debe));
  if (!(await confirmar(`Anular ${titulo.toLowerCase()}`, `¿Anular ${titulo.toLowerCase()} del ${fechaCorta(m.fecha)} por ${importe}? No se borra: queda tachado y deja de contar en el saldo.`, { ok: 'Sí, anular', peligro: true }))) return;
  const { error } = await db.rpc(m.tipo === 'pago' ? 'anular_pago_proveedor' : 'anular_nota_proveedor', { p_id: m.ref_id });
  if (error) return toast(mensaje(error, 'No se anuló'), 'error');
  toast(`${titulo} anulad${/^(Nota|Compra)/.test(titulo) ? 'a' : 'o'}`);
  cargar();
}

/* ── Registrar pago ──────────────────────────────────────────────────── */
function registrarPago(f) {
  const remitos = remitosImpagos();
  const fechaIn = h('input', { class: 'input', type: 'date', value: hoyISO(), max: hoyISO(), 'aria-label': 'Fecha del pago' });
  // Texto y no type=number: "150.000" es ciento cincuenta mil (numeroAR), no 150
  const monto = h('input', { class: 'input input-xl num', inputmode: 'decimal', placeholder: '0', 'aria-label': 'Monto del pago' });
  const medio = h('select', { class: 'select', 'aria-label': 'Cómo pagaste' }, ...Object.entries(MEDIOS).map(([k, v]) => h('option', { value: k }, v)));
  const chequeFecha = h('input', { class: 'input', type: 'date', 'aria-label': 'Fecha de cobro del cheque' });
  // Libro de cheques (docs/gestion-v23.sql): número, banco y si es propio o de un tercero
  const chequeNumero = h('input', { class: 'input', inputmode: 'numeric', placeholder: 'Ej: 12345678', 'aria-label': 'Número de cheque' });
  const chequeBanco = h('input', { class: 'input', placeholder: 'Ej: Banco Nación', 'aria-label': 'Banco del cheque' });
  const chequeEmisor = h('select', { class: 'select', 'aria-label': 'De quién es el cheque' }, ...Object.entries(EMISORES).map(([k, v]) => h('option', { value: k }, v)));
  const campoCheque = h('div', { class: 'hidden' },
    h('div', { class: 'grid2' },
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Fecha de cobro del cheque'), chequeFecha),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Número de cheque'), chequeNumero)),
    h('div', { class: 'grid2' },
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Banco'), chequeBanco),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'El cheque es'), chequeEmisor)));
  const esCheque = () => ['cheque', 'echeq'].includes(medio.value);
  medio.addEventListener('change', () => campoCheque.classList.toggle('hidden', !esCheque()));
  const nota = h('input', { class: 'input', placeholder: 'Opcional', 'aria-label': 'Nota del pago' });
  // Descuento al pagar: un campo donde Daniel escribe "10", "10+4" o "2,5". Viene con el del proveedor (el primero) o vacío.
  const descuentos = descuentosDe(proveedor(f.proveedor));
  const elegirDesc = h('input', { class: 'input num', id: 'cc-pago-desc', inputmode: 'decimal', placeholder: 'Ej: 10+4', 'aria-label': 'Descuento al pagar en %',
    value: descuentos.length ? textoPcts(descuentos[0]) : '' });
  // Con varios descuentos cargados en el proveedor: botoncitos que completan el campo
  const chipsDesc = descuentos.length > 1 ? h('div', { class: 'cc-reparto-cab' }, ...descuentos.map(d => h('button', { class: 'btn btn-sm', type: 'button',
    onclick: () => { elegirDesc.value = textoPcts(d); elegirDesc.dispatchEvent(new Event('input')); } }, nombreDescuento(d)))) : null;
  const textoDesc = h('p', { class: 'hint cc-hint', id: 'cc-pago-desc-texto', 'aria-live': 'polite' });
  let descuento = 0;
  // Lo escrito → { nombre, pct, pcts? }; vacío o inválido (rojo) no se aplica
  const descElegido = () => {
    const txt = elegirDesc.value.trim();
    const pcts = txt ? leerPcts(txt) : null;
    elegirDesc.classList.toggle('input-error', !!txt && !pcts);
    if (!pcts) return null;
    const del = descuentos.find(x => textoPcts(x) === pcts.map(v => String(v).replace('.', ',')).join('+'));
    return pcts.length > 1 ? { nombre: del?.nombre ?? '', pct: pctEfectivo(pcts), pcts } : { nombre: del?.nombre ?? '', pct: pcts[0] };
  };
  // Pago a cuenta: no se aplica a ninguna factura; queda a favor y baja el saldo igual
  const aCuenta = h('input', { type: 'checkbox', id: 'cc-pago-a-cuenta', 'aria-label': 'Pago a cuenta' });
  const cajaRemitos = h('div', {});

  // Las facturas arrancan sin tildar: Daniel elige cuáles paga y el total se suma solo (después lo puede cambiar)
  const casillas = remitos.map(r => ({ r, input: h('input', { type: 'checkbox', 'aria-label': `Pagar ${r.nro_comprobante ? `Nº ${r.nro_comprobante}` : 'boleta'} del ${fechaCorta(r.fecha)}` }),
    aplica: h('b', { class: 'num cc-aplica' }) }));
  const todas = h('button', { class: 'btn btn-sm', type: 'button', id: 'cc-tildar-todas', onclick: () => {
    const tildar = casillas.some(c => !c.input.checked);
    casillas.forEach(c => { c.input.checked = tildar; });
    orden.length = 0; if (tildar) orden.push(...casillas);
    manual = false; recalcular();
  } }, 'Tildar todas');
  cajaRemitos.append(h('div', { class: 'cc-reparto-cab' }, h('label', { class: 'label' }, 'Qué boletas pagás'), todas),
    h('p', { class: 'hint cc-hint' }, 'Tocá las boletas que pagás: el total se suma solo. Si no tocás ninguna, se paga lo más viejo primero.'),
    h('div', { class: 'cc-reparto' }, ...casillas.map(({ r, input, aplica }) => h('label', { class: 'check cc-remito' }, input,
      h('span', {}, r.nro_comprobante ? `Nº ${r.nro_comprobante}` : 'Boleta', h('span', { class: 'muted' }, ` · ${fechaCorta(r.fecha)} · debe ${money(r.pendiente)}`)),
      aplica))));
  const resumen = h('div', { class: 'cc-reparto-res cc-resumen-fijo', 'aria-live': 'polite' });
  const confirmar = h('button', { class: 'btn btn-green btn-lg', id: 'cc-pago-confirmar', onclick: () => guardar() });
  let reparto = { aplicaciones: [], aCuenta: 0 };
  let notasPorFactura = null;   // con el total exacto de lo tildado: una nota por factura, así quedan canceladas completas
  let manual = false;           // Daniel escribió el total a mano: no se pisa con la suma
  const orden = [];             // facturas tildadas, en el orden en que se tildaron
  const recalcular = () => {
    const tildados = aCuenta.checked ? [] : orden;
    cajaRemitos.classList.toggle('hidden', aCuenta.checked);
    const d = descElegido();
    const plan = planPago(tildados.map(c => c.r), d ? d.pct : 0);
    if (!manual) monto.value = tildados.length ? String(plan.neto).replace('.', ',') : '';
    const valor = numeroAR(monto.value) || 0;
    const exacto = tildados.length > 0 && valor > 0 && centavos2(valor) === centavos2(plan.neto);
    const destino = aCuenta.checked ? [] : (tildados.length ? tildados : casillas).map(c => c.r);
    if (exacto) {
      reparto = { aplicaciones: plan.filas.filter(x => x.pago > 0).map(x => ({ recepcion_id: x.recepcion_id, monto: x.pago })), aCuenta: 0 };
      notasPorFactura = d ? plan.filas.filter(x => x.descuento > 0) : null;
      descuento = d ? plan.descuento : 0;
    } else {
      reparto = repartirPago(valor, destino, !tildados.length);
      notasPorFactura = null;
      const base = d ? baseDescuento(valor, d.pct, destino.length ? destino.reduce((t, r) => t + r.pendiente, 0) : null) : 0;
      descuento = d ? descuentoPronto(base, d.pct) : 0;
    }
    for (const c of casillas) {
      const a = reparto.aplicaciones.find(x => x.recepcion_id === c.r.id);
      c.aplica.textContent = a ? `paga ${money(a.monto)}` : '';
    }
    textoDesc.textContent = !d ? '' : descuento ? `Te descuentan ${money(descuento)} (${nombreCorto(d)}).` : 'Tocá las boletas para ver el descuento.';
    todas.textContent = orden.length === casillas.length && casillas.length ? 'Destildar todas' : 'Tildar todas';
    const lineas = [];
    if (exacto) {
      lineas.push(`Boletas elegidas: ${tildados.length} · ${money(plan.bruto)}`);
      if (d && plan.descuento > 0) lineas.push(`Descuento ${nombreCorto(d)}: − ${money(plan.descuento)}`);
      lineas.push(['PAGÁS: ' + money(plan.neto), 'cc-pagas']);
    } else if (valor) {
      lineas.push(aCuenta.checked ? 'Pago a cuenta: no se aplica a ninguna factura, queda a favor y baja el saldo.' : reparto.aCuenta > 0
        ? `${remitos.length ? 'Sobran' : 'Quedan'} ${money(reparto.aCuenta)}: quedan a cuenta (igual bajan el saldo).`
        : `Todo el pago se aplica a ${tildados.length ? 'las boletas elegidas' : 'lo más viejo'}.`);
      if (descuento > 0) lineas.push(`Descuento ${nombreCorto(d)}: − ${money(descuento)}`);
      lineas.push(['PAGÁS: ' + money(valor), 'cc-pagas']);
    }
    resumen.replaceChildren(...lineas.map(t => (Array.isArray(t) ? h('div', { class: t[1] }, t[0]) : h('div', {}, t))));
    confirmar.replaceChildren(icon('save'), valor > 0 ? `Confirmar pago de ${money(valor)}` : 'Confirmar pago');
  };
  monto.addEventListener('input', () => { manual = true; recalcular(); });
  for (const c of casillas) c.input.addEventListener('change', () => {
    const k = orden.indexOf(c); if (k >= 0) orden.splice(k, 1);
    if (c.input.checked) orden.push(c);
    manual = false;   // al tildar o destildar el total vuelve a sumarse solo
    recalcular();
  });
  elegirDesc.addEventListener('input', () => { if (orden.length) manual = false; recalcular(); });
  aCuenta.addEventListener('change', () => { if (!aCuenta.checked) manual = false; recalcular(); });
  recalcular();

  const guardar = unaVez(async () => {
    const valor = numeroAR(monto.value);
    if (!(valor > 0)) { toast('Elegí las boletas o escribí el total a pagar', 'error'); monto.focus(); return; }
    recalcular();
    const cheque = esCheque();
    // Boletas que quedan canceladas completas con este pago (más su descuento)
    const dePor = id => Number(notasPorFactura?.find(x => x.recepcion_id === id)?.descuento ?? (reparto.aplicaciones.length === 1 ? descuento : 0));
    const canceladas = reparto.aplicaciones.filter(a => { const r = remitos.find(x => x.id === a.recepcion_id);
      return r && centavos2(a.monto) + centavos2(dePor(a.recepcion_id)) >= centavos2(r.pendiente); }).length;
    const listo = v => canceladas ? `Listo: se ${canceladas === 1 ? 'canceló 1 boleta' : `cancelaron ${canceladas} boletas`} (pagaste ${money(v)})` : `Listo: pago de ${money(v)} a ${f.nombre} guardado`;
    const { data, error } = await db.rpc('registrar_pago_proveedor', { p: {
      proveedor: f.proveedor, fecha: fechaIn.value || hoyISO(), monto: valor, medio: medio.value,
      cheque_fecha_cobro: cheque ? chequeFecha.value || null : null,
      cheque_numero: cheque ? chequeNumero.value.trim() || null : null, cheque_banco: cheque ? chequeBanco.value.trim() || null : null,
      cheque_emisor: cheque ? chequeEmisor.value : null,
      nota: nota.value.trim() || null, aplicaciones: reparto.aplicaciones,
    } });
    if (error) { toast(mensaje(error, 'No se guardó el pago'), 'error'); return; }
    closeModal();
    // Sin docs/gestion-v23.sql la función vieja guarda el pago pero no el número ni el banco del cheque
    if (cheque && !('descuentos' in (proveedor(f.proveedor) ?? {}))) toast(`El pago Nº ${data} se guardó, pero sin el número ni el banco del cheque. ${AVISO_V23}`, 'error');
    // El descuento va después del pago: si falla, el pago ya quedó y se avisa qué falta cargar a mano
    const d = descElegido();
    if (d && descuento > 0) {
      // Total exacto de lo tildado: una nota por factura (cada una ligada a la suya). Si no: una sola nota, ligada solo si hay una factura y entra
      const unico = reparto.aplicaciones.length === 1 ? casillas.find(c => c.r.id === reparto.aplicaciones[0].recepcion_id) : null;
      const ligar = unico && centavos2(reparto.aplicaciones[0].monto) + centavos2(descuento) <= centavos2(unico.r.pendiente);
      const notas = notasPorFactura ?? [{ recepcion_id: ligar ? unico.r.id : null, descuento }];
      let errorNota = null;
      for (const n of notas) {
        const r = await db.rpc('registrar_nota_proveedor', { p: {
          proveedor: f.proveedor, fecha: fechaIn.value || hoyISO(), tipo: 'credito', monto: n.descuento,
          motivo: `Descuento por pronto pago ${nombreDescuento(d)} · pago Nº ${data}`,
          recepcion_id: n.recepcion_id,
        } });
        if (r.error) { errorNota = r.error; break; }
      }
      if (errorNota) {
        toast(`El pago Nº ${data} se guardó, pero el descuento de ${money(descuento)} no: cargalo con "Nota de crédito / débito". (${mensaje(errorNota, 'No se guardó la nota')})`, 'error');
        cargar();
        return;
      }
      toast(listo(valor));
    } else toast(listo(valor));
    cargar();
  });

  openModal({
    title: `Pago a ${f.nombre}`,
    body: h('div', {},
      remitos.length
        ? h('div', { class: 'field' },
            h('label', { class: 'check' }, aCuenta, h('span', {}, h('b', {}, 'Pago a cuenta'), ' · no se aplica a ninguna factura, queda a favor')),
            cajaRemitos)
        : h('p', { class: 'hint' }, 'No hay remitos sin pagar: el pago queda a cuenta y baja el saldo igual.'),
      h('div', { class: 'field', id: 'cc-pago-descuento' },
        h('label', { class: 'label' }, 'Descuento al pagar (%)'), elegirDesc, chipsDesc, textoDesc),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Total a pagar ($)'), monto),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Cómo pagaste'), medio),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Fecha'), fechaIn)),
      campoCheque,
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Nota'), nota),
      resumen),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), confirmar],
  });
  // Enter confirma (menos en botones y listas, que ya hacen lo suyo con Enter)
  resumen.parentElement.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input:not([type=checkbox])')) { e.preventDefault(); guardar(); } });
  monto.focus();   // ya está en pantalla: con un setTimeout el foco volvía acá si se pasaba rápido a otro campo
}

/* ── Nota de crédito / débito ────────────────────────────────────────── */
function registrarNota(f) {
  const tipo = h('select', { class: 'select', 'aria-label': 'Tipo de nota' },
    h('option', { value: 'credito' }, 'Nota de crédito (te descuenta: devolución, bonificación)'),
    h('option', { value: 'debito' }, 'Nota de débito (te suma: flete, intereses)'));
  const fechaIn = h('input', { class: 'input', type: 'date', value: hoyISO(), max: hoyISO(), 'aria-label': 'Fecha de la nota' });
  const monto = h('input', { class: 'input input-xl num', inputmode: 'decimal', placeholder: '0', 'aria-label': 'Monto de la nota' });
  const motivo = h('input', { class: 'input', placeholder: 'Ej: devolución de 2 faros', 'aria-label': 'Motivo' });
  const compras = cc.movimientos.filter(m => m.tipo === 'compra');
  const remito = h('select', { class: 'select', 'aria-label': 'Remito de la nota' }, h('option', { value: '' }, 'Ninguno en especial'),
    ...compras.map(m => h('option', { value: m.ref_id }, `${m.detalle} · ${fechaCorta(m.fecha)} · ${money(m.debe)}`)));

  const guardar = unaVez(async () => {
    const valor = numeroAR(monto.value);
    if (!(valor > 0)) { toast('Escribí el monto de la nota', 'error'); monto.focus(); return; }
    const { error } = await db.rpc('registrar_nota_proveedor', { p: {
      proveedor: f.proveedor, fecha: fechaIn.value || hoyISO(), tipo: tipo.value, monto: valor,
      motivo: motivo.value.trim() || null, recepcion_id: remito.value || null,
    } });
    if (error) { toast(mensaje(error, 'No se guardó la nota'), 'error'); return; }
    closeModal();
    toast(`Nota de ${tipo.value === 'credito' ? 'crédito' : 'débito'} de ${money(valor)} guardada`);
    cargar();
  });

  openModal({
    title: `Nota de ${f.nombre}`,
    body: h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Qué nota es'), tipo),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Monto ($)'), monto),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Fecha'), fechaIn),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Motivo'), motivo)),
      compras.length ? h('div', { class: 'field' }, h('label', { class: 'label' }, 'De qué remito (opcional)'), remito) : null),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('save'), 'Guardar nota')],
  });
  monto.focus();   // ya está en pantalla: con un setTimeout el foco volvía acá si se pasaba rápido a otro campo
}

/* ── Factura por total (sin artículos): para los proveedores sin robot o lo que no se quiere cargar renglón por renglón ── */
function facturaPorTotal(f) {
  const nro = h('input', { class: 'input', placeholder: 'Ej: 0001-00001234', 'aria-label': 'Número de factura' });
  const fechaIn = h('input', { class: 'input', type: 'date', value: hoyISO(), max: hoyISO(), 'aria-label': 'Fecha de la factura' });
  // Texto y no type=number: "150.000" es ciento cincuenta mil (numeroAR), no 150
  const monto = h('input', { class: 'input input-xl num', inputmode: 'decimal', placeholder: '0', 'aria-label': 'Total de la factura con IVA' });
  const aviso = h('p', { class: 'aviso hidden', id: 'cc-ft-aviso', role: 'alert' });
  let avisado = '';   // una compra parecida ya avisada: si toca Guardar otra vez con los mismos datos, se carga igual
  [nro, fechaIn, monto].forEach(el => el.addEventListener('input', () => { avisado = ''; aviso.classList.add('hidden'); }));

  const guardar = unaVez(async () => {
    const valor = numeroAR(monto.value);
    if (!(valor > 0)) { toast('Escribí el total de la factura', 'error'); monto.focus(); return; }
    const fecha = fechaIn.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha > hoyISO()) { toast('Poné la fecha de la factura (no puede ser más adelante que hoy)', 'error'); fechaIn.focus(); return; }
    const datos = compraPorTotal({ proveedor: f.proveedor, nro: nro.value, fecha, total: valor });
    let sistema;
    try { sistema = await sistemaDe(f.proveedor); } catch (e) { toast(errorAmigable(e, 'No se guardó: no se pudo revisar si ya estaba cargada'), 'error'); return; }
    const mismo = datos.nro_comprobante && sistema.compras.find(c => mismoNumero(datos.nro_comprobante, c.nro_comprobante));
    if (mismo) { toast(`La factura Nº ${mismo.nro_comprobante} ya está cargada (${fechaCorta(mismo.fecha)}). No se cargó de nuevo.`, 'error'); nro.focus(); return; }
    const clave = JSON.stringify([datos.nro_comprobante, fecha, datos.total]);
    const parecida = !sinCargar({ docs: [{ comprobante: datos.nro_comprobante ?? '', fecha, total: datos.total, saldo: datos.total }], compras: sistema.compras, notas: [] }).facturas.length;
    if (parecida && avisado !== clave) {
      avisado = clave;
      aviso.textContent = `Ya hay una compra de ${money(datos.total)} de esa fecha (o de días cerca) sin el mismo número. Si es otra factura, tocá Guardar de nuevo.`;
      aviso.classList.remove('hidden');
      return;
    }
    const { data, error } = await db.rpc('confirmar_recepcion', { p: datos });
    if (error) { toast(mensaje(error, 'No se guardó la factura'), 'error'); return; }
    closeModal();
    toast(`Factura de ${money(datos.total)} cargada a ${f.nombre} (compra Nº ${data})`);
    cargar();
  });
  monto.addEventListener('keydown', e => { if (e.key === 'Enter') guardar(); });

  openModal({
    title: `Factura de ${f.nombre}`,
    body: h('div', {},
      h('p', { class: 'hint cc-hint' }, 'Para cargar una factura entera sin escribir artículo por artículo: suma a lo que le debés y no toca el stock. '
        + 'Si querés sumar la mercadería al stock, cargala en Recepción.'),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Total de la factura con IVA ($)'), monto),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Número de factura'), nro),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Fecha'), fechaIn)),
      aviso),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('save'), 'Guardar factura')],
  });
  monto.focus();
}

/* ── Plazo de pago ───────────────────────────────────────────────────── */
/** Guarda el plazo (null = sin plazo) y vuelve a pintar. Devuelve true si se guardó. */
async function guardarPlazo(f, valor) {
  const { data, error } = await db.from('proveedores').update({ plazo_dias: valor }).eq('slug', f.proveedor).select('slug');
  if (error || !data?.length) { toast(error ? mensaje(error, 'No se guardó el plazo') : 'No se guardó el plazo: no se encontró el proveedor', 'error'); return false; }
  const p = proveedor(f.proveedor);
  if (p) p.plazo_dias = valor;
  toast(valor == null ? `${f.nombre}: sin plazo de pago` : `${f.nombre}: plazo de ${valor} días`);
  cargar();
  return true;
}

function editarPlazo(f) {
  const dias = h('input', { class: 'input input-xl num', type: 'number', min: 0, max: 365, inputmode: 'numeric', value: f.plazo_dias ?? '',
    placeholder: 'Ej: 30', 'aria-label': 'Plazo de pago en días' });
  const guardar = unaVez(async () => {
    const txt = dias.value.trim();
    const valor = txt === '' ? null : Number(txt);
    if (valor != null && !(Number.isInteger(valor) && valor >= 0 && valor <= 365)) { toast('El plazo va en días: un número de 0 a 365', 'error'); dias.focus(); return; }
    if (await guardarPlazo(f, valor)) closeModal();   // si no se guardó, queda abierto con lo escrito
  });
  dias.addEventListener('keydown', e => { if (e.key === 'Enter') guardar(); });
  openModal({
    title: `Plazo de pago de ${f.nombre}`,
    body: h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Plazo de pago (días)'), dias),
      h('p', { class: 'hint cc-hint' }, 'Cuántos días te da para pagar cada remito. Pasado ese plazo, figura como vencido. Dejalo vacío si no tiene plazo.')),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('save'), 'Guardar')],
  });
  dias.focus(); dias.select();
}

/* ── Avisos de vencimiento (docs/gestion-v23.sql: cc_vencimientos) ───── */
async function traerVencimientos() {
  const { data, error } = await db.rpc('cc_vencimientos', {});
  if (error) { console.warn('[gestion] vencimientos:', error.message); return { error }; }
  return { filas: data || [] };
}

const dias = k => `${k} ${k === 1 ? 'día' : 'días'}`;
const textoVence = f => (f.dias < 0 ? `venció hace ${dias(-f.dias)}` : f.dias === 0 ? 'vence hoy' : `vence en ${dias(f.dias)} (${fechaCorta(f.vence)})`);
const nombreVenc = f => (f.nro_comprobante ? `Nº ${f.nro_comprobante}` : f.tipo === 'nota_debito' ? 'Nota de débito' : 'Compra sin número');

function abrirProveedor(slug) {
  const fila = cc.filas.find(f => f.proveedor === slug);
  if (fila) verDetalle(fila);
}

function bloqueVencimientos() {
  const v = cc.vencimientos;
  if (!v) return null;
  if (v.error) {
    return h('p', { class: 'hint', id: 'cc-venc-error' }, faltaV23(v.error) || /function|404/i.test(v.error.message ?? '')
      ? `Para ver los avisos de vencimiento: ${AVISO_V23}` : 'No se pudieron revisar los vencimientos. Volvé a entrar en un rato.');
  }
  const a = avisoVencimientos(v.filas, hoyISO());
  if (!a.vencidas.length && !a.porVencer.length) return null;
  const fila = f => h('li', {},
    h('span', { class: 'cc-sc-nombre' }, h('button', { class: 'link', onclick: () => abrirProveedor(f.proveedor) }, h('b', {}, f.nombre)),
      ` · ${nombreVenc(f)} del ${fechaCorta(f.fecha)} · `, h('span', { class: f.dias < 0 ? 'egreso' : '' }, textoVence(f))),
    h('b', { class: 'num' }, money(f.queda)));
  const grupo = (id, titulo, filas, clase) => h('details', { class: 'cc-resumen-docs', open: true },
    h('summary', { class: clase }, titulo), h('ul', { class: 'cc-resumen-lista', id }, ...filas.map(fila)));
  return h('div', { class: 'card card-pad cc-resumen', id: 'cc-vencimientos' },
    h('div', { class: 'cc-resumen-top' }, icon('notification_important'), h('b', {}, 'Avisos de vencimiento'),
      h('span', { class: 'muted' }, 'según el plazo de pago de cada proveedor')),
    a.vencidas.length ? grupo('cc-venc-vencidas', `Vencidas: ${a.vencidas.length} por ${money(a.totalVencido)}`, a.vencidas, 'egreso') : null,
    a.porVencer.length ? grupo('cc-venc-pronto', `Vencen en los próximos 7 días: ${a.porVencer.length} por ${money(a.totalPorVencer)}`, a.porVencer, '') : null);
}

/** Aviso arriba de todo al entrar al panel si hay facturas vencidas o que vencen esta semana (se cierra hasta la próxima vez). */
export async function avisarVencimientos() {
  const caja = $('g-avisos');
  if (!caja) return;
  try { if (sessionStorage.getItem('danichap-aviso-venc')) return; } catch { /* sin almacenamiento: avisa igual */ }
  const v = await traerVencimientos();
  if (v.error) return;   // sin v23 o sin conexión: Cuentas corrientes lo explica; acá no se molesta
  const a = avisoVencimientos(v.filas, hoyISO());
  if (!a.vencidas.length && !a.porVencer.length) { caja.replaceChildren(); return; }
  const partes = [a.vencidas.length ? `${a.vencidas.length} ${a.vencidas.length === 1 ? 'factura vencida' : 'facturas vencidas'} (${money(a.totalVencido)})` : null,
    a.porVencer.length ? `${a.porVencer.length} que ${a.porVencer.length === 1 ? 'vence' : 'vencen'} en los próximos 7 días (${money(a.totalPorVencer)})` : null].filter(Boolean);
  const cerrar = () => { caja.replaceChildren(); try { sessionStorage.setItem('danichap-aviso-venc', '1'); } catch { /* nada */ } };
  caja.replaceChildren(h('div', { class: 'aviso g-aviso-venc', role: 'status', id: 'g-aviso-venc' },
    icon('notification_important'), h('span', {}, `Proveedores: tenés ${partes.join(' y ')}.`),
    h('button', { class: 'btn btn-sm', onclick: () => { cerrar(); mostrarVista('cuentas'); } }, 'Ver'),
    h('button', { class: 'btn btn-sm btn-icon', 'aria-label': 'Cerrar aviso', title: 'Cerrar aviso', onclick: cerrar }, icon('close'))));
}

/* ── Libro de cheques (cheques entregados a proveedores, docs/gestion-v23.sql) ── */
async function verCheques() {
  cc.actual = null;
  // shortcut: trae hasta 1000 cheques (pendientes primero por fecha); si algún día son más, paginar o filtrar por año
  const { data, error } = await db.from('pagos_proveedor')
    .select('id, proveedor, fecha, monto, medio, cheque_fecha_cobro, cheque_numero, cheque_banco, cheque_emisor, cheque_estado, cheque_estado_fecha, anulado')
    .in('medio', ['cheque', 'echeq']).order('cheque_fecha_cobro', { ascending: true, nullsFirst: false }).limit(1000);
  if (error) return toast(faltaV23(error) ? `Para usar el libro de cheques: ${AVISO_V23}` : errorAmigable(error, 'No se pudieron traer los cheques'), 'error');
  const { pendientes, cobrados, rechazados } = ordenarCheques(data || []);
  if (data?.length === 1000) toast('Hay más de 1000 cheques: puede que falten algunos en la lista', 'error');
  const hoy = hoyISO();
  const total = pendientes.reduce((s, c) => s + Number(c.monto), 0);
  const nombre = slug => cc.filas.find(f => f.proveedor === slug)?.nombre || proveedor(slug)?.nombre || slug;
  const fila = (c, botones) => {
    const falta = c.cheque_fecha_cobro ? -diasVencido(c.cheque_fecha_cobro, hoy) : null;
    return h('li', { class: 'cc-sc-fila', 'data-cheque': c.id },
      h('span', { class: 'cc-sc-nombre' },
        h('b', {}, `${c.medio === 'echeq' ? 'Echeq' : 'Cheque'}${c.cheque_numero ? ` Nº ${c.cheque_numero}` : ''}`),
        ` · ${nombre(c.proveedor)}`, c.cheque_banco ? ` · ${c.cheque_banco}` : null, c.cheque_emisor ? ` · ${EMISORES[c.cheque_emisor].toLowerCase()}` : null,
        h('span', { class: 'cc-sc-pagado muted' }, `Entregado el ${fechaCorta(c.fecha)}`,
          c.cheque_estado === 'pendiente'
            ? (c.cheque_fecha_cobro ? ` · se cobra el ${fechaCorta(c.cheque_fecha_cobro)}${falta > 0 ? ` (en ${dias(falta)})` : ' (ya se puede cobrar)'}` : ' · sin fecha de cobro')
            : ` · ${c.cheque_estado} el ${fechaCorta(c.cheque_estado_fecha)}`)),
      h('b', { class: 'num' }, money(c.monto)), ...botones);
  };
  const lista = (id, filas, botones = () => []) => h('ul', { class: 'cc-resumen-lista', id }, ...filas.map(c => fila(c, botones(c))));
  $('cc-lista').classList.add('hidden');
  $('cc-total').replaceChildren();
  const det = $('cc-detalle');
  det.classList.remove('hidden');
  det.replaceChildren(...[
    h('button', { class: 'btn btn-sm cc-volver', onclick: () => cargar() }, icon('arrow_back'), 'Todos los proveedores'),
    h('div', { class: 'card card-pad cc-resumen', id: 'cc-libro-cheques' },
      h('div', { class: 'cc-resumen-top' }, icon('money'), h('h3', {}, 'Libro de cheques'),
        h('span', { class: 'muted' }, 'cheques que le diste a tus proveedores')),
      h('p', { class: 'hint cc-hint' }, 'Se cargan solos al registrar un pago con cheque. Cuando el proveedor lo cobra, tocá Cobrado. '
        + 'Si te lo rechazan, tocá Rechazado: el pago se anula y vuelve la deuda.'),
      h('p', { class: 'cc-resumen-saldos num', id: 'cc-cheques-total' }, pendientes.length
        ? `Por cobrar: ${pendientes.length} ${pendientes.length === 1 ? 'cheque' : 'cheques'} por ${money(total)}` : 'No hay cheques por cobrar.'),
      pendientes.length ? lista('cc-cheques-pendientes', pendientes, c => [
        h('button', { class: 'btn btn-sm btn-green', onclick: () => marcarCheque(c, 'cobrado') }, icon('check'), 'Cobrado'),
        h('button', { class: 'btn btn-sm btn-red', onclick: () => marcarCheque(c, 'rechazado') }, icon('block'), 'Rechazado')]) : null,
      cobrados.length ? h('details', { class: 'cc-resumen-docs' }, h('summary', {}, `Cobrados (${cobrados.length})`),
        lista('cc-cheques-cobrados', cobrados, c => [h('button', { class: 'btn btn-sm', onclick: () => marcarCheque(c, 'pendiente') }, icon('undo'), 'No se cobró')])) : null,
      rechazados.length ? h('details', { class: 'cc-resumen-docs' }, h('summary', {}, `Rechazados (${rechazados.length})`), lista('cc-cheques-rechazados', rechazados)) : null),
  ].filter(Boolean));
}

const marcarCheque = unaVez(async (c, estadoNuevo) => {
  const que = `el cheque${c.cheque_numero ? ` Nº ${c.cheque_numero}` : ''} de ${money(c.monto)}`;
  const textos = {
    cobrado: ['Cheque cobrado', `¿Marcar ${que} como cobrado?`, 'Sí, cobrado', false],
    rechazado: ['Cheque rechazado', `¿Marcar ${que} como rechazado? El pago se anula y vuelve la deuda con el proveedor. No se puede deshacer. `
      + 'Si con ese pago cargaste un descuento por pronto pago, también se anula esa nota de crédito.', 'Sí, rechazado', true],
    pendiente: ['Volver a por cobrar', `¿${que[0].toUpperCase()}${que.slice(1)} todavía no se cobró?`, 'Sí, volver', false],
  }[estadoNuevo];
  if (!(await confirmar(textos[0], textos[1], { ok: textos[2], peligro: textos[3] }))) return;
  const { error } = await db.rpc('marcar_cheque', { p_id: c.id, p_estado: estadoNuevo });
  if (error) { toast(faltaV23(error) ? AVISO_V23 : mensaje(error, 'No se marcó el cheque'), 'error'); return; }
  toast(estadoNuevo === 'rechazado' ? 'Cheque rechazado: el pago quedó anulado y volvió la deuda' : estadoNuevo === 'cobrado' ? 'Cheque cobrado' : 'El cheque volvió a "por cobrar"');
  verCheques();
});

/* ── Descuentos por pronto pago del proveedor (docs/gestion-v23.sql: proveedores.descuentos) ── */
const pctTexto = pct => `${String(Number(pct)).replace('.', ',')}%`;
const nombreCorto = d => (d.pcts ? d.pcts.map(x => String(x).replace('.', ',')).join('+') : pctTexto(d.pct));   // "10+4" o "5%"
const textoPcts = d => (d.pcts ?? [d.pct]).map(x => String(x).replace('.', ',')).join('+');   // lo que se escribe en el campo: "10+4", "2,5"
const nombreDescuento = d => (d.nombre ? `${nombreCorto(d)} · ${d.nombre}` : nombreCorto(d));
const textoDescuentos = p => {
  const l = descuentosDe(p);
  return l.length ? `Descuentos por pronto pago: ${l.map(nombreDescuento).join(' / ')}` : 'Sin descuentos por pronto pago';
};

function editarDescuento(f) {
  const p = proveedor(f.proveedor) || {};
  const filas = h('div', { id: 'cc-desc-filas' });
  const agregar = (d = { nombre: '', pct: '' }) => {
    const nombre = h('input', { class: 'input', value: d.nombre, placeholder: 'Ej: pagando a 7 días', 'aria-label': 'Condición del descuento', maxlength: 80 });
    const pct = h('input', { class: 'input num', inputmode: 'decimal', value: d.pcts ? d.pcts.join('+').replace(/\./g, ',') : d.pct === '' ? '' : String(d.pct).replace('.', ','), placeholder: 'Ej: 5 o 10+4', 'aria-label': 'Descuento en %' });
    const fila = h('div', { class: 'grid2 cc-desc-fila' },
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Condición'), nombre),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Descuento (%)'),
        h('div', { class: 'cc-desc-pct' }, pct, h('button', { class: 'btn btn-sm btn-icon', type: 'button', 'aria-label': 'Quitar este descuento', title: 'Quitar', onclick: () => fila.remove() }, icon('delete')))));
    filas.append(fila);
    return nombre;
  };
  descuentosDe(p).forEach(d => agregar(d));
  if (!filas.children.length) agregar();
  const guardar = unaVez(async () => {
    const { lista, error: mal } = leerDescuentos([...filas.querySelectorAll('.cc-desc-fila')].map(el => ({
      nombre: el.querySelector('[aria-label="Condición del descuento"]').value, pct: el.querySelector('[aria-label="Descuento en %"]').value })));
    if (mal) { toast(mal, 'error'); return; }
    const { data, error } = await db.from('proveedores').update({ descuentos: lista }).eq('slug', f.proveedor).select('slug');
    if (error || !data?.length) { toast(error ? (faltaV23(error) ? AVISO_V23 : mensaje(error, 'No se guardaron los descuentos')) : 'No se guardaron los descuentos: no se encontró el proveedor', 'error'); return; }
    p.descuentos = lista;
    closeModal();
    toast(`${f.nombre}: ${textoDescuentos(p).toLowerCase()}`);
    cargar();
  });
  openModal({
    title: `Descuentos por pronto pago de ${f.nombre}`,
    body: h('div', {},
      h('p', { class: 'hint cc-hint' }, 'Cargá todos los descuentos que te da este proveedor. Si son varios seguidos, escribilos con + (por ejemplo 10+4). Al registrar un pago elegís cuál corresponde y se carga solo como nota de crédito. Para quitar uno, tocá el tachito.'),
      filas,
      h('button', { class: 'btn btn-sm', type: 'button', id: 'cc-desc-agregar', onclick: () => agregar().focus() }, icon('add'), 'Agregar otro descuento')),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('save'), 'Guardar')],
  });
  filas.querySelector('input')?.focus();
}

/* ── Cargar el resumen que manda el proveedor en PDF (lo lee la función leer-factura) ── */
const aBase64 = archivo => new Promise((ok, mal) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.onerror = () => mal(new Error('No se pudo leer el archivo'));
  r.readAsDataURL(archivo);
});

function cargarResumenPdf(f) {
  const file = h('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png', 'aria-label': 'Resumen del proveedor (PDF o foto)' });
  const zona = h('div', { id: 'cc-pdf-zona', 'aria-live': 'polite' });
  let fila = null;
  const btnLeer = h('button', { class: 'btn btn-primary', id: 'cc-pdf-leer' }, icon('document_scanner'), 'Leer el resumen');
  const btnGuardar = h('button', { class: 'btn btn-green hidden', id: 'cc-pdf-guardar' }, icon('save'), 'Guardar resumen');

  btnLeer.addEventListener('click', unaVez(async () => {
    const archivo = file.files[0];
    if (!archivo) { toast('Elegí el PDF del resumen', 'error'); return; }
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(archivo.type)) { toast('Subí el resumen en PDF o una foto (JPG/PNG)', 'error'); return; }
    btnLeer.disabled = true; btnGuardar.classList.add('hidden'); fila = null;
    zona.replaceChildren(h('span', { class: 'spinner-sm' }), ' Leyendo el resumen… puede tardar hasta un minuto.');
    try {
      const { data, error } = await db.functions.invoke('leer-factura', { body: { archivo: await aBase64(archivo), media_type: archivo.type, proveedor: f.nombre, tipo: 'resumen' } });
      if (error) {
        let detalle = {};
        try { detalle = await error.context?.json?.(); } catch { /* sin cuerpo */ }
        throw new Error(detalle?.codigo === 'ia_no_configurada' ? 'la lectura automática todavía no está activada' : detalle?.error || error.message);
      }
      fila = resumenDesdeLectura(data?.datos, f.proveedor);
      if (!fila) throw new Error('no se encontró el saldo en el archivo. Si es un resumen, hay que actualizar la función leer-factura en Supabase');
      const d = fila.detalle;
      zona.replaceChildren(h('div', { class: 'cc-resumen' },
        h('p', { class: 'cc-resumen-saldos num', id: 'cc-pdf-saldo' }, `Saldo según ${f.nombre}: ${money(fila.saldo_segun_proveedor)} · ${d.length} ${d.length === 1 ? 'comprobante pendiente' : 'comprobantes pendientes'}`),
        fila.datos.advertencias.length ? h('p', { class: 'egreso' }, `Para revisar: ${fila.datos.advertencias.join(' · ')}`) : null,
        d.length ? h('ul', { class: 'cc-resumen-lista', id: 'cc-pdf-lista' }, ...d.map(x => h('li', {},
          h('span', {}, x.comprobante || 'Comprobante sin número', x.fecha ? h('span', { class: 'muted' }, ` · ${fechaCorta(x.fecha)}`) : null,
            x.condicion ? h('span', { class: 'muted' }, ` · ${x.condicion}`) : null),
          h('b', { class: `num ${x.saldo < 0 ? 'ganancia' : ''}` }, x.saldo < 0 ? `${money(-x.saldo)} a favor` : money(x.saldo))))) : null,
        h('p', { class: 'hint cc-hint' }, 'Revisá que el saldo sea el del resumen. Al guardar, se compara con tu sistema y te muestra las facturas que te faltan cargar.')));
      btnGuardar.classList.remove('hidden');
      if (data.limite_diario) toast(`Resumen leído (hoy: ${data.lecturas_hoy} de ${data.limite_diario} lecturas)`);
    } catch (e) {
      zona.replaceChildren(h('p', { class: 'egreso', role: 'alert' }, `No se pudo leer el resumen: ${e.message}.`));
    } finally {
      btnLeer.disabled = false;
    }
  }));

  btnGuardar.addEventListener('click', unaVez(async () => {
    if (!fila) return;
    const { error } = await db.from('resumenes_proveedor').insert(fila);
    if (error) { toast(faltaV23(error) || /row-level security/i.test(error.message ?? '') ? `No se guardó el resumen: ${AVISO_V23}` : mensaje(error, 'No se guardó el resumen'), 'error'); return; }
    closeModal();
    toast(`Resumen de ${f.nombre} guardado`);
    cargar();
  }));

  openModal({
    title: `Resumen de ${f.nombre} (PDF)`,
    body: h('div', {},
      h('p', { class: 'hint cc-hint' }, 'Subí el resumen de cuenta que te manda el proveedor. Se lee solo y queda igual que el que bajan los robots.'),
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Archivo del resumen'), file),
      zona),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), btnLeer, btnGuardar],
  });
}

/* ── Imprimir el estado de cuenta (opcional) ─────────────────────────── */
function imprimirEstado(f) {
  const { config } = estado;
  const movs = cc.movimientos.filter(m => !m.anulado);
  const impagos = remitosImpagos();
  const der = { style: 'text-align:right' };
  $('print-area').replaceChildren(h('div', { class: 'cmp', id: 'cc-impresion' },
    h('div', { class: 'cmp-head' },
      h('div', {}, h('h1', {}, config.nombre_negocio || 'DANICHAP'), h('div', {}, `Estado de cuenta con ${f.nombre}`)),
      h('div', der, h('div', {}, `Al ${fechaCorta(hoyISO())}`), h('b', {}, Number(f.saldo) < 0 ? `Saldo a favor: ${money(-f.saldo)}` : `Saldo: ${money(f.saldo)}`))),
    impagos.length ? h('div', {}, h('b', {}, 'Remitos sin pagar'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fecha'), h('th', {}, 'Comprobante'), h('th', der, 'Falta pagar'))),
        h('tbody', {}, ...impagos.map(r => h('tr', {}, h('td', {}, fechaCorta(r.fecha)), h('td', {}, r.nro_comprobante ? `Nº ${r.nro_comprobante}` : 'Sin número'),
          h('td', der, money(r.pendiente))))))) : null,
    h('b', {}, 'Movimientos'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fecha'), h('th', {}, 'Detalle'), h('th', der, 'Debe'), h('th', der, 'Haber'), h('th', der, 'Saldo'))),
      h('tbody', {}, ...movs.map(m => {
        const { titulo, detalle } = tituloMovimiento(m);
        return h('tr', {}, h('td', {}, fechaCorta(m.fecha)), h('td', {}, detalle ? `${titulo} · ${detalle}` : titulo),
          h('td', der, Number(m.debe) ? money(m.debe) : ''), h('td', der, Number(m.haber) ? money(m.haber) : ''), h('td', der, money(m.saldo)));
      }))),
    h('div', { class: 'tot' }, Number(f.saldo) < 0 ? `A FAVOR ${money(-f.saldo)}` : `SALDO ${money(f.saldo)}`)));
  document.body.classList.add('printing');
  setTimeout(() => { window.print(); document.body.classList.remove('printing'); }, 50);
}

/* ── Inicio ──────────────────────────────────────────────────────────── */
export function iniciarCuentas() {
  registrarVista('cuentas', () => { cc.actual = null; cc.verAnulados = false; cargar(); });
}
