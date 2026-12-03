// gestion/proveedores.js — Proveedores (logística, WhatsApp), importación de listas de precios y estado de robots.
import {
  $, h, icon, vacio, db, toast, money, fecha, estado, DIAS, cargarProveedores, openModal, closeModal, confirmar,
  registrarVista, cargarSheetJS, unaVez, leerTextoPdf, mesListaDe, bloquearModal, errorAmigable, linkWhatsApp,
} from './core.js?v=54';
import { parsearLibro, filasDePdf, aFilasDePrecio, mesDeLista, mesCorto, separarPreciosRaros } from './listas.js?v=54';
import { numeroAR } from './texto.js?v=54';
import { estadoPrecios } from './robots.js?v=54';

const MONEDAS = { ARS: 'Pesos', USD: 'Dólares', EUR: 'Euros' };
// Qué precio de su lista viene en la factura (docs/gestion-v20.sql): lo usa Recepción → Cargar a mano
const PRECIO_FACTURA = { neto: 'Neto (con mi descuento)', lista: 'Lista' };
const cotizacionDe = m => Number(estado.config[m === 'USD' ? 'cotizacion_usd' : 'cotizacion_eur']) || 0;

async function cargar() {
  await cargarProveedores();
  mostrarPendientes();
  // 3 corridas por día (06/12/18 h) × proveedores: 400 alcanza para encontrar la última buena de cada uno
  const { data: runs } = await db.from('scraper_runs').select('distribuidor, inicio, fin, ok, productos, error')
    .order('inicio', { ascending: false }).limit(400);
  const porProveedor = {};
  for (const r of runs || []) (porProveedor[r.distribuidor] ??= []).push(r);

  $('prov-list').replaceChildren(...estado.proveedores.map(p => {
    const e = estadoPrecios(porProveedor[p.slug] || [], fecha);
    const moneda = p.moneda && p.moneda !== 'ARS' ? p.moneda : null;
    return h('div', { class: 'card prov-card' + (p.activo ? '' : ' off') },
      h('div', { class: 'prov-card-head' },
        h('div', {}, h('h3', {}, p.nombre),
          h('div', { class: 'muted', style: 'font-size:13px', title: e.detalle || '' },
            h('span', { class: 'dot ' + e.tipo }), e.texto),
          // Solo si ya tiene precios (sin precios, "Lista de nov" al lado de "todavía no se cargaron" confunde)
          e.tipo !== 'none' && mesListaDe(p.slug)?.mes ? h('span', { class: 'chip' + (mesListaDe(p.slug).vieja ? ' chip-amber' : ' chip-gray'), title: 'Mes de la lista: se ve en el buscador' }, `Lista de ${mesCorto(mesListaDe(p.slug).mes)}`) : null,
          moneda ? h('span', { class: 'chip chip-amber', title: 'Se pasa a pesos con la cotización de Ajustes' },
            `Lista en ${MONEDAS[moneda].toLowerCase()} · ${moneda} 1 = ${money(cotizacionDe(moneda))}`) : null),
        h('div', { class: 'prov-acts' },
          // En azul solo si todavía no tiene precios: así se ve de un vistazo qué lista falta cargar
          h('button', { class: 'btn btn-sm' + (e.tipo === 'none' ? ' btn-primary' : ''), title: `Cargar la lista de precios de ${p.nombre} (Excel o PDF)`, onclick: () => importarLista(p) },
            icon('upload_file'), 'Lista'),
          /^https?:\/\//i.test(p.web ?? '') ? h('a', { class: 'btn btn-sm', href: p.web, target: '_blank', rel: 'noopener', title: 'Abrir la web del proveedor' }, icon('open_in_new'), 'Web') : null,
          h('button', { class: 'btn btn-sm', onclick: () => editarProveedor(p) }, icon('edit'), 'Editar'))),
      h('div', { class: 'prov-card-body' },
        h('div', {}, h('span', { class: 'label' }, 'Pasa'),
          p.dias_visita?.length ? h('div', { class: 'dias' }, ...DIAS.map((d, i) => h('span', { class: 'dia' + (p.dias_visita.includes(i) ? ' on' : '') }, d)))
                                : h('span', { class: 'muted' }, 'Sin días cargados')),
        h('div', {}, h('span', { class: 'label' }, 'Pedido mínimo'), p.pedido_minimo ? money(p.pedido_minimo) : h('span', { class: 'muted' }, '—')),
        h('div', {}, h('span', { class: 'label' }, 'WhatsApp'), p.whatsapp || h('span', { class: 'muted' }, 'sin cargar'))));
  }));
}

function editarProveedor(p) {
  const nombre = h('input', { class: 'input', value: p.nombre });
  const whatsapp = h('input', { class: 'input', type: 'tel', value: p.whatsapp || '', placeholder: 'Ej: 11 5555-1234' });
  const minimo = h('input', { class: 'input num', type: 'number', min: 0, value: p.pedido_minimo ?? '' });
  const notas = h('textarea', { class: 'input', rows: 2 }, p.notas || '');
  const activo = h('input', { type: 'checkbox', checked: p.activo });
  const dias = DIAS.map((d, i) => h('input', { type: 'checkbox', checked: p.dias_visita?.includes(i), 'aria-label': d }));
  const web = h('input', { class: 'input', type: 'url', value: p.web || '', placeholder: 'https://… (donde entrás a ver precios)' });
  const moneda = h('select', { class: 'select' }, ...Object.entries(MONEDAS).map(([k, t]) => h('option', { value: k, selected: (p.moneda || 'ARS') === k ? true : null }, t)));
  const facturaPrecio = h('select', { class: 'select', 'aria-label': 'Precio que figura en la factura' },
    ...Object.entries(PRECIO_FACTURA).map(([k, t]) => h('option', { value: k, selected: (p.factura_precio || 'neto') === k ? true : null }, t)));
  const guardar = async () => {
    const datos = {
      nombre: nombre.value.trim() || p.nombre, whatsapp: whatsapp.value.trim() || null,
      pedido_minimo: minimo.value === '' ? null : Number(minimo.value), notas: notas.value.trim() || null,
      activo: activo.checked, dias_visita: dias.map((c, i) => (c.checked ? i : null)).filter(i => i !== null),
    };
    // La columna web llega con docs/proveedores-web.sql: sin ella, guardar el resto igual
    if ('web' in p) {
      const url = web.value.trim();
      if (url && !/^https?:\/\//i.test(url)) { toast('La página web tiene que empezar con http:// o https://', 'error'); return; }
      datos.web = url || null;
    }
    if ('moneda' in p) {   // llega con docs/gestion-v5.sql
      if (moneda.value !== (p.moneda || 'ARS') && !(await confirmar('Cambiar la moneda',
        `Los precios de ${p.nombre} que ya están cargados se van a leer en ${MONEDAS[moneda.value].toLowerCase()}. Lo correcto es volver a cargar su lista después (botón Lista). ¿Cambiar igual?`, { ok: 'Sí, cambiar' }))) return;
      datos.moneda = moneda.value;
    }
    if ('factura_precio' in p) datos.factura_precio = facturaPrecio.value;   // llega con docs/gestion-v20.sql
    const { error } = await db.from('proveedores').update(datos).eq('slug', p.slug);
    if (error) { toast(error.message, 'error'); return; }
    closeModal(); toast('Proveedor guardado', 'success'); cargar();
  };
  openModal({
    title: `Proveedor: ${p.nombre}`,
    body: h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Nombre'), nombre),
      h('div', { class: 'field' }, h('label', { class: 'label' }, '¿Qué días pasa o entrega?'),
        h('div', { class: 'dias dias-edit' }, ...DIAS.map((d, i) => h('label', { class: 'dia-check' }, dias[i], d)))),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'WhatsApp para pedidos'), whatsapp),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Pedido mínimo ($)'), minimo)),
      'web' in p ? h('div', { class: 'field' }, h('label', { class: 'label' }, 'Página web (para buscar desde Buscar y vender)'), web) : null,
      'moneda' in p ? h('div', { class: 'field' }, h('label', { class: 'label' }, 'Su lista de precios está en'), moneda) : null,
      'factura_precio' in p ? h('div', { class: 'field' }, h('label', { class: 'label' }, 'Precio que figura en la factura'), facturaPrecio,
        h('p', { class: 'hint', style: 'margin:4px 0 0' }, 'Es el costo que se pone solo al cargar una compra a mano con el código.')) : null,
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Notas (condiciones, horarios, vendedor)'), notas),
      h('label', { class: 'check' }, activo, 'Activo')),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('save'), 'Guardar')],
  });
}

/* ── Importar lista de precios de UN proveedor (Excel / CSV / PDF, uno o varios archivos) ── */
// Cada proveedor importa en su propia lista: los precios de uno nunca pisan los de otro.
const LOTE = 1000;   // filas por pedido: listas grandes (Reposiciones ~10.000) no llegan al límite de tiempo de la API
const recordar = slug => { try { return JSON.parse(localStorage.getItem(`danichap-lista-${slug}`)) || {}; } catch { return {}; } };
const guardarRecuerdo = (slug, v) => { try { localStorage.setItem(`danichap-lista-${slug}`, JSON.stringify(v)); } catch { /* sin almacenamiento: no pasa nada */ } };

async function leerArchivo(archivo) {
  if (/\.pdf$/i.test(archivo.name)) {
    return [{ nombre: archivo.name.replace(/\.pdf$/i, ''), filas: filasDePdf(await leerTextoPdf(archivo)) }];
  }
  const XLSX = await cargarSheetJS();
  let wb;
  if (/\.csv$/i.test(archivo.name)) {
    // Excel en castellano exporta CSV con ";" — se detecta el separador que más aparece
    const texto = await archivo.text();
    const sep = (texto.match(/;/g) || []).length > (texto.match(/,/g) || []).length ? ';' : ',';
    // raw: los números quedan como texto y los lee aNumero ("58.300" = 58300, código "00123" se conserva)
    wb = XLSX.read(texto, { type: 'string', FS: sep, raw: true });
  } else {
    // cellDates: las celdas de fecha llegan como fecha (de ahí sale el mes de la lista, ej. Almas y Senesa)
    wb = XLSX.read(await archivo.arrayBuffer(), { raw: true, cellDates: true });   // un .xls que en realidad es una tabla HTML también
  }
  // Todas las hojas (Francar viene en 17, Senesa una por familia de productos)
  return wb.SheetNames.map(nombre => ({ nombre, filas: XLSX.utils.sheet_to_json(wb.Sheets[nombre], { header: 1, defval: '' }) }));
}

/** Sin proveedor elegido (botón de arriba): primero se elige de quién es la lista. */
function elegirProveedorParaLista() {
  openModal({
    title: '¿De qué proveedor es la lista?', wide: true,
    body: h('div', { class: 'elegir-prov' }, ...estado.proveedores.filter(p => p.activo).map(p =>
      h('button', { class: 'btn', onclick: () => importarLista(p) }, icon('upload_file'), p.nombre))),
  });
}

function importarLista(p) {
  const previo = recordar(p.slug);
  const etiqueta = h('label', { class: 'archivo-btn' }, icon('upload_file'), h('span', {}, 'Elegir Excel o PDF'));
  const file = h('input', { type: 'file', class: 'archivo-oculto', multiple: true, accept: '.xls,.xlsx,.csv,.ods,.pdf' });
  etiqueta.prepend(file);
  const nombres = h('span', { class: 'muted' }, 'Podés elegir varios archivos juntos (ej. lista + especiales).');
  const vista = h('div', {});
  const moneda = h('select', { class: 'select' }, ...Object.entries(MONEDAS).map(([k, t]) => h('option', { value: k, selected: (p.moneda || 'ARS') === k ? true : null }, t)));
  const descuento = h('input', { class: 'input num', inputmode: 'decimal', value: previo.descuento ?? 0 });
  const sumarIva = h('input', { type: 'checkbox', checked: previo.sumarIva ? true : null });
  // Siempre arranca destildado: lo que se eligió para otra lista (ej. Mello manda 5 PDF) no se arrastra
  const reemplazar = h('input', { type: 'checkbox' });
  // Mes de la lista: sale del archivo (nombre, hoja o encabezado). Si no lo dice, queda vacío y Daniel lo elige
  // (antes quedaba el mes actual y una lista vieja parecía al día)
  const ahora = new Date(), hoyMes = `${ahora.getFullYear()}-${String(ahora.getMonth() + 1).padStart(2, '0')}`;
  const mesLista = h('input', { class: 'input', type: 'month', max: hoyMes, 'aria-label': 'Mes de la lista' });
  const botonImportar = h('button', { class: 'btn btn-primary' }, icon('upload'), h('span', {}, 'Importar'));
  const botonCancelar = h('button', { class: 'btn', onclick: closeModal }, 'Cancelar');
  // Si el panel no la lee bien (o es de un proveedor nuevo con un formato raro): se manda tal cual para que la carguemos
  const botonRevisar = h('button', { class: 'btn', title: 'Mandar el archivo para que lo carguen a mano', onclick: () => enviarARevisar(p, [...file.files]) },
    icon('outgoing_mail'), 'Enviar a revisar');
  const confirmacion = h('div', { class: 'aviso hidden', role: 'alert' });
  let confirmado = false;   // "borrar lo que no venga" / "cambiar de moneda" se confirman en la misma ventana
  const textoBoton = t => { botonImportar.lastChild.textContent = t; };
  const progreso = h('div', { class: 'progreso hidden' }, h('div', { class: 'barra' }), h('span', {}));
  let leido = null, hojasLeidas = null;
  const analizar = archivos => {
    const libro = parsearLibro(hojasLeidas, { minimoPrecio: moneda.value === 'ARS' ? 100 : 1 });
    const { productos, raros } = separarPreciosRaros(libro.productos);
    leido = { ...libro, productos, raros, archivos };
  };

  const opciones = () => ({ descuentoPct: numeroAR(descuento.value) || 0, sumarIva: sumarIva.checked });
  const previsualizar = () => {
    if (!leido) return;
    if (!leido.productos.length) {
      vista.replaceChildren(h('div', { class: 'aviso' }, 'No pude leer los productos de este archivo. Tocá ', h('b', {}, 'Enviar a revisar'),
        ': nos llega el archivo y la cargamos nosotros.'));
      return;
    }
    const filas = aFilasDePrecio(leido.productos, opciones());
    const m = moneda.value;
    confirmado = false; confirmacion.classList.add('hidden');
    textoBoton(`Importar ${leido.productos.length.toLocaleString('es-AR')} productos`);
    vista.replaceChildren(
      h('div', { class: 'aviso ok' },
        h('b', {}, `Encontré ${leido.productos.length.toLocaleString('es-AR')} productos`),
        leido.archivos.length > 1 ? ` en ${leido.archivos.length} archivos` : '',
        leido.porHoja.filter(x => x.productos).length > 1 ? ` (${leido.porHoja.filter(x => x.productos).length} hojas)` : '', '.',
        leido.preciosSinIva === true ? (sumarIva.checked ? ' La lista dice SIN IVA: se le suma el 21% (si no corresponde, destildá "Sumar 21% de IVA").' : ' La lista dice que los precios son SIN IVA.') : leido.preciosSinIva === false ? ' La lista dice que los precios incluyen IVA.' : '',
        leido.descartadas ? ` ${leido.descartadas} renglones sin precio no se importan.` : '',
        leido.repetidos ? ` ${leido.repetidos} códigos se repiten con productos distintos: se guardan todos.` : '',
        leido.raros?.length ? h('b', {}, ` ${leido.raros.length} precios parecen códigos de pieza (ej. ${leido.raros[0].descripcion.slice(0, 40)}: ${leido.raros[0].precio.toLocaleString('es-AR')}) y no se importan.`) : '',
        mesLista.value ? '' : h('b', {}, ' La lista no dice de qué mes es: elegilo arriba en "Mes de la lista".'),
        m !== 'ARS' ? ` Precios en ${MONEDAS[m].toLowerCase()}: se ven en pesos con la cotización de Ajustes (${money(cotizacionDe(m))}).` : ''),
      h('div', { class: 'tbl-wrap', style: 'max-height:250px' }, h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Código'), h('th', {}, 'Descripción'), h('th', {}, 'Rubro'), h('th', { class: 'right' }, 'Lista'), h('th', { class: 'right' }, 'Tu costo'))),
        h('tbody', {}, ...filas.slice(0, 30).map(f => h('tr', {}, h('td', { class: 'muted' }, f.codigo.slice(0, 24)), h('td', {}, f.descripcion), h('td', { class: 'muted' }, f.rubro || ''),
          h('td', { class: 'right num' }, m === 'ARS' ? money(f.precio_lista) : `${m} ${f.precio_lista}`),
          h('td', { class: 'right num' }, h('b', {}, m === 'ARS' ? money(f.precio_neto) : `${m} ${f.precio_neto}`))))))),
      filas.length > 30 ? h('p', { class: 'muted' }, `… y ${(filas.length - 30).toLocaleString('es-AR')} más.`) : null);
  };

  file.addEventListener('change', async () => {
    if (!file.files.length) return;
    const archivos = [...file.files];
    nombres.textContent = archivos.map(a => a.name).join(' · ');
    vista.replaceChildren(vacio('hourglass_top', archivos.some(a => /\.pdf$/i.test(a.name)) ? 'Leyendo el PDF…' : 'Leyendo la planilla…'));
    try {
      hojasLeidas = [];
      for (const a of archivos) hojasLeidas.push(...(await leerArchivo(a)));
      analizar(archivos);
      mesLista.value = mesDeLista({ nombres: archivos.map(a => a.name), hojas: hojasLeidas }) || '';
      // La lista dice SIN IVA y es la primera vez con este proveedor: se suma el 21% (se ve en el aviso y se puede destildar)
      if (leido.preciosSinIva === true && previo.sumarIva === undefined) sumarIva.checked = true;
      previsualizar();
    } catch (e) {
      leido = null;
      vista.replaceChildren(h('div', { class: 'aviso' }, `No pude leer el archivo: ${e.message}`));
    }
  });
  [descuento, sumarIva, reemplazar, mesLista].forEach(el => el.addEventListener('input', previsualizar));
  // En dólares o euros los precios son chicos (12,5): se vuelve a leer la lista con esa moneda en mente
  moneda.addEventListener('input', () => { if (hojasLeidas) analizar(leido?.archivos || []); previsualizar(); });

  // unaVez: un doble clic no importa la lista dos veces
  const importar = unaVez(async () => {
    if (!leido?.productos.length) { toast('Elegí primero la lista (Excel o PDF)', 'error'); return; }
    if (!/^\d{4}-\d{2}$/.test(mesLista.value)) { toast('Elegí de qué mes es la lista ("Mes de la lista")', 'error'); mesLista.focus(); return; }
    // Cambiar la moneda: todos los precios del proveedor pasan a leerse en la moneda nueva, así que la lista
    // tiene que reemplazar a la anterior (si no, lo viejo en pesos quedaría multiplicado por el dólar)
    const cambiaMoneda = 'moneda' in p && moneda.value !== (p.moneda || 'ARS');
    if ((cambiaMoneda || reemplazar.checked) && !confirmado) {
      confirmacion.textContent = cambiaMoneda
        ? `La lista de ${p.nombre} pasa a ${MONEDAS[moneda.value].toLowerCase()}: para que no se mezclen precios, los productos que no vengan en este archivo quedan como "ya no figura". ¿Seguimos?`
        : `Los productos de ${p.nombre} que no vengan en este archivo quedan como "ya no figura" (no aparecen más en el buscador). ¿Seguimos?`;
      confirmacion.classList.remove('hidden');
      confirmacion.scrollIntoView({ block: 'nearest' });
      textoBoton('Sí, importar y borrar lo que no venga');
      confirmado = true;
      return;
    }
    if (cambiaMoneda) reemplazar.checked = true;
    const filas = aFilasDePrecio(leido.productos, opciones());
    guardarRecuerdo(p.slug, { descuento: numeroAR(descuento.value) || 0, sumarIva: sumarIva.checked });
    // Sin docs/gestion-v5.sql todavía: un solo pedido con la función anterior (alcanza para listas chicas)
    const probar = await db.rpc('importar_lista_lote', { p_proveedor: p.slug, p_rows: [] });
    if (probar.error && /importar_lista_lote/.test(probar.error.message) && /find|exist/i.test(probar.error.message)) {
      const { data, error } = await db.rpc('importar_lista_precios', { p_proveedor: p.slug, p_rows: filas, p_reemplazar: reemplazar.checked });
      if (error) { toast(error.message, 'error'); return; }
      return terminar(data);
    }
    if (probar.error) { toast(errorAmigable(probar.error, 'No se pudo importar'), 'error'); return; }

    // La moneda nueva se guarda ANTES de los precios: si se corta a mitad, lo ya guardado se lee en la moneda
    // correcta (y reintentar no lo vuelve a leer como pesos)
    if (cambiaMoneda && !(await guardarMoneda())) return;
    progreso.classList.remove('hidden');
    bloquearModal(true); botonCancelar.disabled = true; botonImportar.disabled = true;
    let cambios = 0;
    try {
      for (let i = 0; i < filas.length; i += LOTE) {
        progreso.lastChild.textContent = `Guardando ${Math.min(i + LOTE, filas.length).toLocaleString('es-AR')} de ${filas.length.toLocaleString('es-AR')}… (no cierres esta ventana)`;
        progreso.firstChild.style.width = `${Math.round((i / filas.length) * 100)}%`;
        const { data, error } = await db.rpc('importar_lista_lote', { p_proveedor: p.slug, p_rows: filas.slice(i, i + LOTE) });
        if (error) {
          progreso.lastChild.textContent = errorAmigable(error, `Se cortó en ${i.toLocaleString('es-AR')} de ${filas.length.toLocaleString('es-AR')}`, 'tocá "Reintentar": lo ya guardado no se duplica');
          textoBoton('Reintentar');
          return;
        }
        cambios += data || 0;
      }
      progreso.firstChild.style.width = '100%';
      const { data, error } = await db.rpc('finalizar_importacion', {
        p_proveedor: p.slug, p_codigos: [...new Set(filas.map(f => f.codigo))], p_reemplazar: reemplazar.checked, p_cambios: cambios,
      });
      if (error) { progreso.lastChild.textContent = errorAmigable(error, 'No se pudo terminar la importación', 'tocá "Reintentar"'); textoBoton('Reintentar'); return; }
      await terminar(data);
    } finally {
      bloquearModal(false); botonCancelar.disabled = false; botonImportar.disabled = false;
    }
  });
  botonImportar.addEventListener('click', importar);
  const guardarMoneda = async () => {
    if (!('moneda' in p) || moneda.value === (p.moneda || 'ARS')) return true;
    const { error } = await db.from('proveedores').update({ moneda: moneda.value }).eq('slug', p.slug);
    if (error) { toast(errorAmigable(error, 'No se pudo cambiar la moneda del proveedor'), 'error'); return false; }
    p.moneda = moneda.value;
    return true;
  };
  // El mes se ve en el buscador ("Francar · lista ago 2026"). Si se carga solo una parte (un PDF de Mello, las
  // "especiales" de Gómez) sin reemplazar, no se baja a un mes más viejo que el que ya tenía
  const guardarMes = async () => {
    if (!('lista_mes' in p) || !/^\d{4}-\d{2}$/.test(mesLista.value)) return;
    if (!reemplazar.checked && p.lista_mes && p.lista_mes > mesLista.value) return;
    const { error } = await db.from('proveedores').update({ lista_mes: mesLista.value }).eq('slug', p.slug);
    if (error) toast(`La lista se cargó, pero no se pudo guardar el mes: ${error.message}`, 'error');
  };
  const terminar = async data => {
    await guardarMes();
    bloquearModal(false);
    closeModal();
    toast(`Lista de ${p.nombre}: ${Number(data.guardados).toLocaleString('es-AR')} productos`
      + `${data.cambios != null ? ` (${Number(data.cambios).toLocaleString('es-AR')} nuevos o con precio cambiado)` : ''}`
      + `${data.desactivados ? `, ${data.desactivados} ya no figuran` : ''}`, 'success', 10000);
    cargar();
  };

  openModal({
    title: `Lista de precios de ${p.nombre}`, wide: true,
    body: h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Archivo de la lista (Excel, CSV o PDF)'), h('div', { class: 'archivo' }, etiqueta, nombres)),
      h('div', { class: 'grid4' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'La lista está en'), moneda),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Tu descuento (%)'), descuento),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Mes de la lista'), mesLista),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Opciones'),
          h('label', { class: 'check', style: 'margin:4px 0' }, sumarIva, 'Sumar 21% de IVA a los precios'),
          h('label', { class: 'check', style: 'margin:4px 0' }, reemplazar, `Borrar de ${p.nombre} los productos que no vengan en este archivo`))),
      vista, confirmacion, progreso),
    foot: [botonCancelar, botonRevisar, botonImportar],
  });
}

/* ── Proveedor nuevo: nombre (y si quiere WhatsApp y web); después se sube su lista ── */
const aSlug = t => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '').slice(0, 30) || 'proveedor';

function nuevoProveedor() {
  const nombre = h('input', { class: 'input', placeholder: 'Ej: Repuestos San Martín' });
  const whatsapp = h('input', { class: 'input', type: 'tel', placeholder: 'Ej: 11 5555-1234 (opcional)' });
  const web = h('input', { class: 'input', type: 'url', placeholder: 'https://… (opcional)' });
  const guardar = unaVez(async () => {
    const n = nombre.value.trim();
    if (!n) { toast('Escribí el nombre del proveedor', 'error'); nombre.focus(); return; }
    if (estado.proveedores.some(p => p.nombre.toLowerCase() === n.toLowerCase())) { toast(`Ya existe ${n}`, 'error'); return; }
    const url = web.value.trim();
    if (url && !/^https?:\/\//i.test(url)) { toast('La página web tiene que empezar con http:// o https://', 'error'); return; }
    let slug = aSlug(n);
    for (let i = 2; estado.proveedores.some(p => p.slug === slug); i++) slug = `${aSlug(n)}${i}`;
    const orden = Math.max(0, ...estado.proveedores.map(p => p.orden || 0)) + 1;
    const { data, error } = await db.from('proveedores')
      .insert({ slug, nombre: n, whatsapp: whatsapp.value.trim() || null, web: url || null, activo: true, orden }).select().single();
    if (error) { toast(errorAmigable(error, 'No se pudo agregar el proveedor'), 'error'); return; }
    closeModal();
    toast(`Proveedor ${n} agregado. Ahora subí su lista.`, 'success');
    await cargar();
    importarLista(data);   // directo a subir su lista
  });
  [nombre, whatsapp, web].forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter') guardar(); }));
  openModal({
    title: 'Agregar proveedor',
    body: h('div', {},
      h('div', { class: 'field' }, h('label', { class: 'label' }, 'Nombre del proveedor'), nombre),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'WhatsApp para pedidos'), whatsapp),
        h('div', { class: 'field' }, h('label', { class: 'label' }, 'Página web'), web)),
      h('p', { class: 'hint' }, 'Después de agregarlo se abre la ventana para subir su lista (Excel o PDF).')),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), h('button', { class: 'btn btn-primary', onclick: guardar }, icon('add_business'), 'Agregar')],
  });
  setTimeout(() => nombre.focus(), 50);
}

/* ── Lista para revisar: el archivo se guarda (privado) y queda anotado; se avisa por WhatsApp ── */
async function enviarARevisar(p, archivos) {
  if (!archivos.length) { toast('Elegí primero el archivo de la lista', 'error'); return; }
  bloquearModal(true);
  try {
    for (const a of archivos) {
      const ruta = `${p.slug}/${Date.now()}-${a.name.replace(/[^\w.\-]+/g, '_')}`;
      const subida = await db.storage.from('listas').upload(ruta, a, { contentType: a.type || 'application/octet-stream' });
      if (subida.error) throw subida.error;
      const { error } = await db.from('listas_pendientes').insert({ proveedor: p.slug, archivo: ruta, nombre_original: a.name });
      if (error) throw error;
    }
  } catch (e) {
    bloquearModal(false);
    toast(/listas_pendientes|bucket|not found/i.test(String(e.message)) ? 'Falta activar el envío de listas en la base (docs/gestion-v14.sql)' : errorAmigable(e, 'No se pudo enviar la lista'), 'error');
    return;
  }
  bloquearModal(false);
  const texto = `Hola! Subí la lista de precios de ${p.nombre} al sistema de DANICHAP (${archivos.map(a => a.name).join(', ')}) para que la carguen.`;
  openModal({
    title: 'Lista enviada',
    body: h('div', {},
      h('p', { style: 'margin-top:0;font-size:16px' }, `Listo: la lista de ${p.nombre} quedó guardada para revisar. Cuando esté cargada, sus precios aparecen solos en el buscador.`),
      h('p', { class: 'muted' }, 'Avisá por WhatsApp a quien te arma el sistema para que la cargue:')),
    foot: [h('button', { class: 'btn', onclick: closeModal }, 'Cerrar'),
      h('a', { class: 'btn btn-green', href: linkWhatsApp(null, texto), target: '_blank', rel: 'noopener', onclick: () => setTimeout(closeModal, 300) }, icon('chat'), 'Avisar por WhatsApp')],
  });
  mostrarPendientes();
}

async function mostrarPendientes() {
  const box = $('prov-pendientes');
  const { data, error } = await db.from('listas_pendientes').select('proveedor, nombre_original, created_at').eq('estado', 'pendiente')
    .order('created_at', { ascending: false }).limit(20);
  if (error || !data?.length) { box.classList.add('hidden'); return; }   // sin v14 o sin pendientes: nada
  box.classList.remove('hidden');
  box.replaceChildren(icon('hourglass_top'), h('b', {}, ` Listas enviadas para cargar (${data.length}): `),
    data.map(l => `${estado.proveedores.find(p => p.slug === l.proveedor)?.nombre || l.proveedor} — ${l.nombre_original} (${fecha(l.created_at)})`).join(' · '));
}

export function iniciarProveedores() {
  $('prov-nuevo').addEventListener('click', nuevoProveedor);
  $('prov-importar').addEventListener('click', elegirProveedorParaLista);
  registrarVista('proveedores', cargar);
}
