"""Prueba de punta a punta de lo nuevo (listas por proveedor, PDF, búsqueda, filtros, ganancia, venta a mano, dólar).
Contra el ambiente local (npm run dev). Usa las listas reales que mandó Daniel (carpeta Descargas).
Uso: python dev/e2e/nuevas.py
"""
import json
import re
import time
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:8080"
DESCARGAS = Path.home() / "Downloads"
CAPTURAS = Path(__file__).parent / "capturas"
CAPTURAS.mkdir(exist_ok=True)
JOEL = Path(__file__).resolve().parents[2] / "entrega" / "listas" / "Joel-enganches.xlsx"
resultados, errores = [], []


def paso(nombre):
    def envolver(fn):
        def correr(page):
            try:
                resultados.append((nombre, True, fn(page) or ""))
            except Exception as e:  # noqa: BLE001
                cap = CAPTURAS / ("nuevas_" + re.sub(r"\W+", "_", nombre)[:40] + ".png")
                try:
                    page.screenshot(path=str(cap), full_page=True)
                except Exception:  # noqa: BLE001
                    pass
                import traceback; traceback.print_exc()
                resultados.append((nombre, False, f"{type(e).__name__}: {str(e).splitlines()[0][:230]} ({cap.name})"))
        return correr
    return envolver


def vista(page, v):
    page.click(f".tab[data-view='{v}']")
    page.wait_for_load_state("networkidle")


def contar(page, slug):
    return page.evaluate(f"async () => (await _supabase.from('precios_distribuidor').select('id', {{count:'exact', head:true}}).eq('distribuidor','{slug}').eq('activo', true)).count")


def importar(page, slug, archivos, moneda=None, reemplazar=False):
    # Espera el aviso de ESTE proveedor (el de una importación anterior puede seguir en pantalla)
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")
    vista(page, "proveedores")
    tarjeta = page.locator(".prov-card", has=page.locator("h3", has_text=re.compile(rf"^{re.escape(slug)}$", re.I)))
    tarjeta.locator("button", has_text="Lista").click()
    expect(page.locator("#modal-title")).to_contain_text("Lista de precios", timeout=5000)
    page.locator("#modal-body input[type=file]").set_input_files([str(a) for a in archivos])
    expect(page.locator("#modal-body .aviso").first).to_be_visible(timeout=60000)
    aviso = page.locator("#modal-body .aviso").first.inner_text()
    if moneda:
        page.locator("#modal-body select").first.select_option(moneda)
    casilla = page.locator("#modal-body label.check", has_text="Borrar de").locator("input")
    assert not casilla.is_checked(), "'Borrar lo que no venga' tiene que arrancar destildado"
    if reemplazar:
        casilla.click()
    # Si la lista no dice de qué mes es, el panel lo pide (no inventa el mes actual)
    mes = page.locator("#modal-body input[type=month]")
    if not mes.input_value():
        page.click("#modal-foot button:has-text('Importar')")
        expect(page.locator("#toast-container *").filter(has_text="Elegí de qué mes").first).to_be_visible(timeout=5000)
        mes.fill("2026-10")
    expect(page.locator("#modal-foot button.btn-primary")).to_contain_text(re.compile(r"Importar [\d.]+ productos"))
    page.click("#modal-foot button:has-text('Importar')")
    # Al cambiar la moneda (o si se pidió reemplazar) se confirma en la misma ventana, sin perder la lista elegida
    if reemplazar or moneda:
        expect(page.locator("#modal-body .aviso[role=alert]")).to_be_visible(timeout=5000)
        page.click("#modal-foot button:has-text('Sí, importar y borrar')")
    expect(page.locator("#toast-container *").filter(has_text=re.compile(rf"Lista de {re.escape(slug)}.*productos")).first).to_be_visible(timeout=180000)
    return aviso


@paso("Entrar al panel")
def entrar(page):
    page.goto(f"{BASE}/login.html")
    page.evaluate("localStorage.setItem('danichap-dev-usuario', 'admin')")
    page.goto(f"{BASE}/gestion.html")
    page.wait_for_load_state("networkidle")
    expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)


@paso("Importar Francar (Excel, 17 hojas) desde su tarjeta")
def francar(page):
    aviso = importar(page, "Francar", [DESCARGAS / "LISTA FRANCAR Nº3 - 2026   03-08-26.xls"], reemplazar=True)
    n = contar(page, "francar")
    assert n >= 600, f"quedaron {n} activos"
    return f"{n} productos · vista previa: {aviso[:90]}"


@paso("Importar Gómez Torralba (2 archivos juntos)")
def gomez(page):
    importar(page, "Gómez Torralba", [DESCARGAS / "1 gomez torralba.xls", DESCARGAS / "gomez toralba especiales.xlsx"])
    n = contar(page, "gomeztorralba")
    assert n >= 130, f"quedaron {n}"
    return f"{n} productos de los dos archivos"


@paso("Importar Liqui Moly (2 PDF)")
def liqui(page):
    importar(page, "Liqui Moly (DAZ)", [DESCARGAS / "LIQUI MOLI ACEITES.pdf", DESCARGAS / "LIQUI MOLI ADITIVOS.pdf"])
    n = contar(page, "liquimoly")
    assert n >= 120, f"quedaron {n}"
    fila = page.evaluate("async () => (await _supabase.from('precios_distribuidor').select('codigo,descripcion,precio_neto').eq('distribuidor','liquimoly').eq('codigo','8909')).data[0]")
    assert fila and float(fila["precio_neto"]) == 153639, f"8909 mal leído: {fila}"
    return f"{n} productos · 8909 = ${fila['precio_neto']}"


@paso("Importar Reposiciones (9.500 artículos, por lotes)")
def reposiciones(page):
    importar(page, "Reposiciones", [DESCARGAS / "REPOSICIONES 17 ABRIL 2026.xls"])
    n = contar(page, "reposiciones")
    assert n >= 9000, f"quedaron {n}"
    return f"{n} productos"


@paso("Importar Mello (5 PDF de ofertas)")
def mello(page):
    archivos = [DESCARGAS / f"Ofertas {m} Septiembre 2026.pdf" for m in ("Fiat", "Chevrolet", "Ford", "Renault", "Volkswagen")]
    importar(page, "Mello", archivos)
    n = contar(page, "mello")
    assert n >= 250, f"quedaron {n}"
    return f"{n} productos"


@paso("Importar Joel en dólares: se ve en pesos con la cotización")
def joel_dolares(page):
    importar(page, "Joel Enganches", [JOEL], moneda="USD")
    cot = page.evaluate("async () => (await _supabase.from('config_negocio').select('cotizacion_usd').eq('id',1)).data[0].cotizacion_usd")
    vista(page, "mostrador")
    page.keyboard.press("F2")
    page.keyboard.type("malacate 400")
    expect(page.locator("#pos-results .res").first).to_be_visible(timeout=8000)
    costo = page.locator("#pos-results .res", has_text="Malacate").first.locator(".pc").inner_text()
    esperado = f"{int(42000 * float(cot)):,}".replace(",", ".")
    assert esperado in costo.replace(" ", " "), f"costo mostrado {costo!r}, esperado {esperado}"
    return f"US$ 42000 × {cot} → {costo.strip()}"


@paso("Cambiar la cotización en Ajustes actualiza el precio")
def cotizacion(page):
    vista(page, "ajustes")
    page.fill("#cfg-usd", "1.500")
    page.click("#cfg-guardar")
    page.wait_for_timeout(800)
    vista(page, "mostrador")
    page.keyboard.press("F2")
    page.keyboard.type("malacate 400")
    page.wait_for_timeout(1500)
    costo = page.locator("#pos-results .res", has_text="Malacate").first.locator(".pc").inner_text()
    assert "63.000.000" in costo.replace(" ", " "), f"con dólar 1500 esperaba 63.000.000, vi {costo!r}"
    # vuelve todo como estaba (Joel en pesos, dólar 1400)
    page.evaluate("async () => { await _supabase.from('proveedores').update({moneda:'ARS'}).eq('slug','joel'); await _supabase.from('config_negocio').update({cotizacion_usd:1400}).eq('id',1); }")
    return costo.strip()


@paso("Búsqueda exacta: 'gol' no trae paragolpes; orden por la primera palabra")
def busqueda(page):
    page.goto(f"{BASE}/gestion.html")
    page.wait_for_load_state("networkidle")
    page.keyboard.press("F2")
    page.keyboard.type("alma de paragolpe agile")
    expect(page.locator("#pos-results .res").first).to_be_visible(timeout=8000)
    primero = page.locator("#pos-results .res .desc").first.inner_text()
    assert primero.upper().startswith("ALMA"), f"primer resultado: {primero}"
    page.keyboard.press("Escape")
    page.keyboard.type("cola")
    page.wait_for_timeout(1500)
    textos = page.locator("#pos-results .res .desc").all_inner_texts()
    assert textos and all(re.search(r"(^|\s)cola", t, re.I) for t in textos), f"resultados que no empiezan palabra con 'cola': {[t for t in textos if not re.search(r'(^|\s)cola', t, re.I)][:3]}"
    return f"'{primero[:45]}' primero; {len(textos)} resultados con 'cola' como palabra"


@paso("Proveedores abajo del buscador: elegir uno o varios, ver todo lo suyo y buscar solo en ellos")
def filtros(page):
    page.keyboard.press("Escape")
    # Siempre a la vista, aunque no se haya buscado nada
    expect(page.locator("#pos-filtros .filtro", has_text="Francar")).to_be_visible(timeout=8000)
    botones = page.locator("#pos-filtros .filtro").all_inner_texts()
    # Sin escribir: todo lo de Francar, por nombre
    page.locator("#pos-filtros .filtro", has_text="Francar").click()
    expect(page.locator("#pos-results .aviso-listado")).to_be_visible(timeout=8000)
    todos = page.locator("#pos-results .res .meta .chip:first-child").all_inner_texts()
    assert todos and all(t.strip().upper() == "FRANCAR" for t in todos), f"listado de Francar trae: {set(todos)}"
    # Escribiendo: solo en Francar (en la base, no solo entre lo que se ve)
    page.locator("#pos-search").click()
    page.keyboard.type("paragolpe")
    expect(page.locator("#pos-results .aviso-listado")).to_have_count(0, timeout=8000)
    page.wait_for_timeout(600)
    todos = page.locator("#pos-results .res .meta .chip:first-child").all_inner_texts()
    assert todos and all(t.strip().upper() == "FRANCAR" for t in todos), f"buscando en Francar aparecen: {set(todos)}"
    page.keyboard.press("Enter")
    expect(page.locator("#pos-items .ti").first).to_be_visible(timeout=5000)
    page.locator("#pos-filtros .filtro", has_text="Todos").click()   # vuelve a todos para los pasos siguientes
    return f"{len(botones)} botones; listado y búsqueda solo en Francar OK"


@paso("Ganancia en el ticket: elegir 50% y 'a toda la venta'")
def ganancia(page):
    linea = page.locator("#pos-items .ti").first
    linea.locator("button.gan").click()
    expect(page.locator(".gan-selector")).to_be_visible()
    op = page.locator(".gan-op", has_text="50%")
    precio_op = op.locator("span").inner_text()
    op.click()
    precio = page.input_value("#pos-items .ti input.pr")
    chip = page.locator("#pos-items .ti button.gan").first.inner_text()
    assert "50%" in chip, f"chip después de elegir 50%: {chip}"
    return f"50% → {precio_op} (input {precio}) · {chip}"


@paso("Vender a mano (no está en las listas) y cobrar")
def a_mano(page):
    page.click("#pos-manual")
    expect(page.locator("#modal-title")).to_have_text("Vender algo que no está en las listas")
    page.fill("#modal-body input[aria-label='Qué se vende']", "Trabajo de soldadura")
    page.fill("#modal-body input[aria-label='Costo']", "10.000")
    page.fill("#modal-body input[aria-label='Ganancia %']", "50")
    page.locator("#modal-body input[aria-label='Ganancia %']").dispatch_event("input")
    precio = page.input_value("#modal-body input[aria-label='Precio de venta']")
    assert precio in ("15000", "15.000"), f"precio calculado {precio}"
    page.click("#modal-foot button:has-text('Agregar a la venta')")
    expect(page.locator("#pos-items .ti", has_text="Trabajo de soldadura")).to_be_visible()
    page.uncheck("#pos-print")
    page.keyboard.press("F9")
    expect(page.locator(".toast, #toast-container *").filter(has_text=re.compile("Venta N")).first).to_be_visible(timeout=8000)
    item = page.evaluate("async () => (await _supabase.from('venta_items').select('descripcion,precio_unit,costo_unit').eq('descripcion','Trabajo de soldadura').order('id',{ascending:false}).limit(1)).data[0]")
    assert item and float(item["precio_unit"]) == 15000 and float(item["costo_unit"]) == 10000, f"guardado: {item}"
    return f"vendido: {item}"


@paso("Errores de tipeo: 'paragople agil' encuentra parecidos y lo avisa")
def tipeo(page):
    vista(page, "mostrador")
    page.keyboard.press("F2")
    page.keyboard.press("Control+a")
    page.keyboard.type("alma paragople agil")
    expect(page.locator(".aviso-parecidos")).to_be_visible(timeout=8000)
    primero = page.locator("#pos-results .res .desc").first.inner_text()
    assert "PARAGOLPE" in primero.upper() and "AGILE" in primero.upper(), f"primer parecido: {primero}"
    return f"parecido: {primero[:50]}"


@paso("Resaltado de lo buscado y búsquedas recientes")
def resaltado(page):
    page.keyboard.press("Control+a")
    page.keyboard.type("alma agile")
    expect(page.locator("#pos-results .res mark").first).to_be_visible(timeout=8000)
    marcas = page.locator("#pos-results .res").first.locator("mark").all_inner_texts()
    assert marcas and all(" " not in m.strip() for m in marcas), f"tiene que marcar palabras sueltas, marcó: {marcas}"
    page.keyboard.press("Enter")
    page.keyboard.press("Escape")
    expect(page.locator(".recientes .filtro").first).to_be_visible(timeout=3000)
    reciente = page.locator(".recientes .filtro").first.inner_text()
    assert reciente == "alma agile", f"reciente: {reciente}"
    return f"marcado: {marcas} · reciente: {reciente}"


def pesos(n):
    return f"{round(abs(n)):,}".replace(",", ".")


@paso("Libro diario: un gasto de '12.500' se guarda como doce mil quinientos")
def gasto_miles(page):
    vista(page, "libro")
    page.click("#libro-nuevo")
    expect(page.locator("#modal-title")).to_have_text("Cargar gasto o movimiento")
    page.locator("#modal-body input[placeholder='0']").click()
    page.keyboard.type("12.500")
    page.fill("#modal-body input[placeholder^='Opcional']", "Prueba auditoría gasto")
    page.click("#modal-foot button:has-text('Guardar')")
    page.wait_for_timeout(1500)
    if page.locator("#modal-bg").is_visible():
        page.keyboard.press("Escape")
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")
    m = page.evaluate("async () => (await _supabase.from('movimientos').select('id,monto').eq('descripcion','Prueba auditoría gasto').order('id',{ascending:false}).limit(1)).data[0]")
    page.evaluate(f"async () => _supabase.from('movimientos').update({{anulado: true}}).eq('id', {m['id']})")   # que no quede sumando
    assert float(m["monto"]) == 12500, f"se guardó {m['monto']} en vez de 12500"
    return f"monto guardado {m['monto']}"


@paso("Cierre de caja: '150.000' contado se toma como ciento cincuenta mil")
def caja_miles(page):
    vista(page, "ventas")
    page.click("#ventas-cerrar")
    expect(page.locator("#modal-title")).to_contain_text("Cierre de caja")
    inicial = page.locator("#modal-body .field input").first
    inicial.fill("")
    inicial.type("0")
    page.locator("#modal-body .input-xl").type("150.000")
    esperado = int(re.sub(r"\D", "", page.inner_text(".arqueo-total b")) or 0)
    texto = page.inner_text(".arqueo-res")
    page.keyboard.press("Escape")
    d = 150000 - esperado
    assert d == 0 or pesos(d) in texto, f"esperado {esperado}, contado 150.000 → dice «{texto}»"
    return f"esperado $ {pesos(esperado)} → «{texto}»"


@paso("Recepción: corregir una carga actualiza el total del Libro diario (y sin fecha queda la de hoy)")
def corregir_carga(page):
    nro = f"AUD-{int(time.time())}"
    rid = page.evaluate("""async nro => (await _supabase.rpc('confirmar_recepcion', { p: { proveedor: null, nro_comprobante: nro,
        fecha: new Date().toISOString().slice(0, 10), total: 2000, origen: 'manual',
        items: [{ descripcion: 'Prueba auditoría', cantidad: 2, costo_unit: 1000, accion: 'solo' }] } })).data""", nro)
    assert rid, "no se pudo crear la carga de prueba"
    vista(page, "recepcion")
    fila = page.locator("#recepcion-body tr", has_text=nro)
    fila.locator("button:has-text('Corregir')").click()
    expect(page.locator("text=Corrigiendo la carga")).to_be_visible(timeout=8000)
    costo = page.locator(".tbl-recep input[aria-label='Costo unitario']").first
    costo.click()
    page.keyboard.press("Control+a")
    page.keyboard.type("1.500")
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    page.fill("#recepcion-trabajo input[type=date]", "")
    page.dispatch_event("#recepcion-trabajo input[type=date]", "change")
    page.click("button:has-text('Guardar corrección')")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    expect(page.locator("#toast-container *").filter(has_text="Carga corregida").first).to_be_visible(timeout=8000)
    r = page.evaluate("async nro => (await _supabase.from('recepciones').select('total,fecha').eq('nro_comprobante', nro)).data[0]", nro)
    hoy = page.evaluate("new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)")
    assert float(r["total"]) == 3000, f"total después de corregir: {r['total']} (tenía que ser 3000)"
    assert r["fecha"] == hoy, f"fecha guardada: {r['fecha']}"
    return f"total {r['total']} · fecha {r['fecha']}"


@paso("Ventas: con más de 1000 ventas en el período, los totales las cuentan todas")
def ventas_mil(page):
    dia = "2020-01-15"
    filtro = f"gte('created_at','{dia}T03:00:00Z').lt('created_at','2020-01-16T03:00:00Z')"
    n = page.evaluate(f"async () => (await _supabase.from('ventas').select('id',{{count:'exact',head:true}}).{filtro}).count")
    if n < 1001:
        page.evaluate(f"""async () => {{
            const filas = Array.from({{ length: {1001 - n} }}, () => ({{ medio_pago: 'efectivo', total: 1, costo_total: 0, ganancia: 1, created_at: '{dia}T15:00:00Z' }}));
            const {{ error }} = await _supabase.from('ventas').insert(filas);
            if (error) throw new Error(error.message);
        }}""")
    total = page.evaluate(f"async () => (await _supabase.from('ventas').select('id',{{count:'exact',head:true}}).{filtro}.eq('anulada', false)).count")
    vista(page, "ventas")
    page.fill("#ventas-desde", dia)
    page.fill("#ventas-hasta", dia)
    page.dispatch_event("#ventas-hasta", "change")
    expect(page.locator("#st-cant")).to_have_text(str(total), timeout=15000)
    page.click("#ventas-hoy")
    return f"{total} ventas contadas"


@paso("Comparar precios: el '★ más barato' es de verdad el más barato")
def comparar_barato(page):
    vista(page, "reposicion")
    page.click("#repo-agregar")
    page.fill("#modal-body input[aria-label='Buscar repuesto']", "paragolpe")
    expect(page.locator("#modal-body tbody tr").nth(2)).to_be_visible(timeout=8000)
    page.wait_for_timeout(800)
    costos = [int(re.sub(r"\D", "", t) or 0) for t in page.locator("#modal-body tbody tr td:nth-child(4)").all_inner_texts()]
    page.keyboard.press("Escape")
    assert costos[0] == min(costos), f"el primero (★ más barato) cuesta {costos[0]} y hay uno de {min(costos)}"
    return f"{len(costos)} resultados, el primero ${pesos(costos[0])}"


def a_mano_rapido(page, desc, precio):
    page.click("#pos-manual")
    page.fill("#modal-body input[aria-label='Qué se vende']", desc)
    page.fill("#modal-body input[aria-label='Precio de venta']", precio)
    page.click("#modal-foot button:has-text('Agregar a la venta')")
    expect(page.locator("#pos-items .ti", has_text=desc)).to_be_visible()


@paso("Internet lento: lo que se agrega mientras se guarda la venta no se pierde")
def cobrar_lento(page):
    vista(page, "mostrador")
    page.evaluate("""() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('rpc/registrar_venta')
        ? new Promise(ok => setTimeout(ok, 2500)).then(() => f(u, o)) : f(u, o); }""")
    a_mano_rapido(page, "Venta lenta uno", "1000")
    page.uncheck("#pos-print")
    page.keyboard.press("F9")
    page.wait_for_timeout(300)
    a_mano_rapido(page, "Agregado mientras guardaba", "2000")
    expect(page.locator("#toast-container *").filter(has_text=re.compile("Venta N")).first).to_be_visible(timeout=10000)
    page.wait_for_timeout(300)
    queda = page.locator("#pos-items .ti", has_text="Agregado mientras guardaba").count()
    page.goto(f"{BASE}/gestion.html")   # saca la demora puesta en fetch
    page.wait_for_load_state("networkidle")
    expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
    assert queda == 1, "el artículo agregado mientras se guardaba la venta desapareció"
    return "queda en la venta siguiente"


@paso("Anular venta: si falla la anulación en la base, avisa el error y la venta NO queda anulada a medias")
def anular_sin_respaldo(page):
    vid = page.evaluate("""async () => (await _supabase.rpc('registrar_venta', { p_venta: { medio_pago: 'efectivo',
        items: [{ descripcion: 'Prueba anular sin respaldo', cantidad: 1, precio_unit: 1000, reponer: false }] } })).data""")
    assert vid, "no se pudo crear la venta de prueba"
    try:
        # La base contesta como si anular_venta no existiera (así se activaba el respaldo que solo marcaba "anulada")
        page.evaluate("""() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('rpc/anular_venta')
            ? Promise.resolve(new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.anular_venta(p_id) in the schema cache' }),
                { status: 404, headers: { 'Content-Type': 'application/json' } })) : f(u, o); }""")
        vista(page, "ventas")
        page.locator("#ventas-body tr", has=page.locator("td", has_text=re.compile(rf"^{vid}$"))).first.click()
        page.click("#modal-foot button:has-text('Anular')")
        page.click("#modal-foot button:text-is('Anular')")
        expect(page.locator("#toast-container *").filter(has_text="anular_venta").first).to_be_visible(timeout=8000)
        v = page.evaluate(f"async () => (await _supabase.from('ventas').select('anulada').eq('id', {vid})).data[0]")
        assert not v["anulada"], "la venta quedó marcada anulada sin devolver el stock"
    finally:
        page.goto(f"{BASE}/gestion.html")   # saca el fetch simulado
        page.wait_for_load_state("networkidle")
        expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
        page.evaluate(f"async () => _supabase.rpc('anular_venta', {{ p_id: {vid} }})")
    return f"venta Nº {vid}: error a la vista y sigue sin anular"


@paso("Admin de productos: una categoría con HTML se muestra como texto (no se ejecuta)")
def admin_xss(page):
    raro = "<img src=x onerror=window.__xss=1>"
    expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
    pid = page.evaluate("""async raro => (await _supabase.from('productos').insert({ nombre: 'Prueba XSS auditoría', categoria: raro, precio: 1 })
        .select('id').single()).data.id""", raro)
    try:
        page.goto(f"{BASE}/admin.html")
        page.wait_for_load_state("networkidle")
        expect(page.locator("#admin-productos-table tr").first).to_be_visible(timeout=10000)
        page.wait_for_timeout(500)
        xss = page.evaluate("window.__xss")
        opciones = page.locator("#admin-filter-cat option").all_inner_texts()
    finally:
        page.evaluate(f"async () => _supabase.from('productos').delete().eq('id', '{pid}')")
        page.goto(f"{BASE}/gestion.html")
        page.wait_for_load_state("networkidle")
    assert not xss, "la categoría se ejecutó como HTML"
    assert raro in opciones, f"la categoría no aparece como texto: {opciones[:5]}"
    return "se ve como texto"


# ── Cuentas corrientes de proveedores (docs/gestion-v18.sql + gestion/cuentas.js) ──
CC = {"prov": "cromosol", "nro": f"CC-{int(time.time())}", "recepciones": [], "pago": None, "nota": None}


def cc_saldo(page):
    """Saldo y vencidos del proveedor de prueba según la base."""
    return page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p)", CC["prov"])


def cc_abrir(page):
    vista(page, "cuentas")
    page.locator(f".cc-fila[data-proveedor='{CC['prov']}']").first.click()
    expect(page.locator("#cc-detalle h3").first).to_have_text(re.compile("Cromosol", re.I), timeout=8000)


def cc_limpiar(page):
    """Deja la cuenta de prueba sin restos de esta prueba (también de una corrida anterior que se cortó)."""
    page.evaluate("""async p => {
        const pagos = (await _supabase.from('pagos_proveedor').select('id').eq('proveedor', p).eq('nota', 'Prueba e2e').eq('anulado', false)).data || [];
        for (const x of pagos) await _supabase.rpc('anular_pago_proveedor', { p_id: x.id });
        const notas = (await _supabase.from('notas_proveedor').select('id').eq('proveedor', p).eq('motivo', 'Devolución prueba e2e').eq('anulado', false)).data || [];
        for (const x of notas) await _supabase.rpc('anular_nota_proveedor', { p_id: x.id });
        const recs = (await _supabase.from('recepciones').select('id').eq('proveedor', p).like('nro_comprobante', 'CC-%')).data || [];
        for (const x of recs) await _supabase.rpc('anular_recepcion', { p_id: x.id });
        await _supabase.from('proveedores').update({ plazo_dias: null }).eq('slug', p);
    }""", CC["prov"])


def texto_plata(page, sel):
    return page.inner_text(sel).replace("\xa0", " ")


@paso("Cuentas corrientes: una compra de Recepción aparece en la cuenta del proveedor")
def cc_compra(page):
    cc_limpiar(page)
    CC["base"] = float(cc_saldo(page)["saldo"])
    rid = page.evaluate("""async ([p, nro]) => (await _supabase.rpc('confirmar_recepcion', { p: { proveedor: p, nro_comprobante: nro,
        fecha: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), total: 100000, origen: 'manual',
        items: [{ descripcion: 'Prueba cuenta corriente', cantidad: 1, costo_unit: 100000, accion: 'solo' }] } })).data""", [CC["prov"], CC["nro"]])
    assert rid, "no se pudo crear la compra de prueba"
    CC["recepciones"].append(rid)
    vista(page, "cuentas")
    fila = page.locator(f".cc-fila[data-proveedor='{CC['prov']}']").first
    expect(fila).to_be_visible(timeout=8000)
    esperado = CC["base"] + 100000
    assert pesos(esperado) in fila.inner_text().replace("\xa0", " "), f"la fila dice {fila.inner_text()!r}, esperaba $ {pesos(esperado)}"
    adeudado = page.evaluate("async () => (await _supabase.rpc('cc_proveedores', {})).data.reduce((s, x) => s + Math.max(0, x.saldo), 0)")
    assert pesos(adeudado) in texto_plata(page, "#cc-adeudado"), f"total adeudado: {texto_plata(page, '#cc-adeudado')} vs {adeudado}"
    cc_abrir(page)
    expect(page.locator("#cc-movs tr", has_text=CC["nro"])).to_be_visible()
    return f"saldo $ {pesos(esperado)} con el remito {CC['nro']}"


@paso("Cuentas corrientes: pago parcial de '40.000' aplicado al remito baja el saldo")
def cc_pago(page):
    page.click("#cc-pagar")
    expect(page.locator("#modal-title")).to_contain_text("Pago a")
    page.locator("#modal-body input[aria-label='Monto del pago']").click()
    page.keyboard.type("40.000")
    remito = page.locator("#modal-body .cc-remito", has_text=CC["nro"])
    expect(remito.locator("input")).to_be_checked()
    expect(remito.locator(".cc-aplica")).to_contain_text("40.000")
    page.locator("#modal-body select[aria-label='Cómo pagaste']").select_option("transferencia")
    page.fill("#modal-body input[aria-label='Nota del pago']", "Prueba e2e")
    page.click("#modal-foot button:has-text('Guardar pago')")
    expect(page.locator("#toast-container *").filter(has_text=re.compile("Pago Nº")).first).to_be_visible(timeout=8000)
    s = cc_saldo(page)
    assert float(s["saldo"]) == CC["base"] + 60000, f"saldo después del pago: {s['saldo']}"
    pago = page.evaluate("""async p => (await _supabase.from('pagos_proveedor').select('id, monto, medio, pagos_aplicaciones(recepcion_id, monto)')
        .eq('proveedor', p).eq('anulado', false).order('id', { ascending: false }).limit(1)).data[0]""", CC["prov"])
    CC["pago"] = pago["id"]
    ap = pago["pagos_aplicaciones"]
    assert float(pago["monto"]) == 40000 and pago["medio"] == "transferencia", f"pago guardado: {pago}"
    assert len(ap) == 1 and ap[0]["recepcion_id"] == CC["recepciones"][0] and float(ap[0]["monto"]) == 40000, f"aplicación: {ap}"
    expect(page.locator("#cc-saldo")).to_contain_text(pesos(CC["base"] + 60000))
    expect(page.locator("#cc-movs tr.cc-compra", has_text=CC["nro"])).to_contain_text("falta pagar")
    return f"pago Nº {pago['id']} aplicado al remito; saldo $ {pesos(CC['base'] + 60000)}"


@paso("Cuentas corrientes: nota de crédito baja el saldo")
def cc_nota(page):
    page.click("#cc-nota")
    expect(page.locator("#modal-title")).to_contain_text("Nota de")
    page.locator("#modal-body input[aria-label='Monto de la nota']").click()
    page.keyboard.type("10.000")
    page.fill("#modal-body input[aria-label='Motivo']", "Devolución prueba e2e")
    page.click("#modal-foot button:has-text('Guardar nota')")
    expect(page.locator("#toast-container *").filter(has_text="Nota de crédito").first).to_be_visible(timeout=8000)
    s = cc_saldo(page)
    assert float(s["saldo"]) == CC["base"] + 50000, f"saldo después de la nota: {s['saldo']}"
    CC["nota"] = page.evaluate("async p => (await _supabase.from('notas_proveedor').select('id').eq('proveedor', p).eq('motivo', 'Devolución prueba e2e').order('id', { ascending: false }).limit(1)).data[0].id", CC["prov"])
    expect(page.locator("#cc-saldo")).to_contain_text(pesos(CC["base"] + 50000))
    return f"saldo $ {pesos(CC['base'] + 50000)}"


CORTE = "2026-11-14"   # docs/gestion-v18.sql → libro_corte_compras(): desde ese día la caja cuenta los pagos


def hoy_iso(page):
    return page.evaluate("new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)")


@paso("Libro diario: el pago al proveedor figura en el día (egreso desde el corte)")
def cc_libro(page):
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")
    vista(page, "libro")
    page.locator("#libro-modos .subtab[data-modo='dia']").click()
    page.click("#libro-hoy")
    page.wait_for_load_state("networkidle")
    fila = page.locator("#libro-body tr", has=page.locator(".chip", has_text="Pago a proveedor")).filter(has_text="Cromosol").first
    expect(fila).to_be_visible(timeout=8000)
    sale = fila.locator("td.egreso").inner_text().replace("\xa0", " ")
    if hoy_iso(page) >= CORTE:
        assert "40.000" in sale, f"columna Sale: {sale!r}"
        expect(page.locator("#lb-pagos-prov")).to_be_visible()
        return f"egreso {sale.strip()} · {texto_plata(page, '#lb-pagos-prov')}"
    # antes del corte la compra ya había salido de la caja: el pago se lista pero no sale (no cuenta dos veces)
    assert not sale.strip() and "anterior al 14/11" in fila.inner_text(), f"antes del corte: Sale={sale!r} · {fila.inner_text()!r}"
    return "listado; antes del corte no sale de la caja (la compra ya salió)"


@paso("Cuentas corrientes: anular el pago devuelve el saldo (y sale del Libro diario)")
def cc_anular(page):
    cc_abrir(page)
    fila = page.locator("#cc-movs tr.cc-pago:not(.anulada)", has_text="40.000").first
    fila.locator("button:has-text('Anular')").click()
    expect(page.locator("#modal-title")).to_contain_text("Anular pago")
    page.click("#modal-foot button:has-text('Sí, anular')")
    expect(page.locator("#toast-container *").filter(has_text="Pago anulado").first).to_be_visible(timeout=8000)
    s = cc_saldo(page)
    assert float(s["saldo"]) == CC["base"] + 90000, f"saldo después de anular: {s['saldo']}"
    # lo anulado queda escondido; con "Ver anulados" aparece tachado
    expect(page.locator("#cc-movs tr.cc-pago.anulada")).to_have_count(0)
    page.click("#cc-ver-anulados")
    expect(page.locator("#cc-movs tr.cc-pago.anulada").first).to_be_visible()
    hoy = page.evaluate("new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)")
    libro = page.evaluate("async d => (await _supabase.rpc('libro_movimientos', { p_desde: d, p_hasta: d })).data", hoy)
    assert not any(m["tipo"] == "pago_proveedor" and m["ref_id"] == CC["pago"] for m in libro), "el pago anulado sigue en el Libro diario"
    return f"saldo vuelve a $ {pesos(CC['base'] + 90000)}"


@paso("Cuentas corrientes: plazo de 30 días → un remito de hace 45 días figura vencido 1 a 30")
def cc_vencido(page):
    page.click("#cc-plazo")
    page.fill("#modal-body input[aria-label='Plazo de pago en días']", "30")
    page.click("#modal-foot button:has-text('Guardar')")
    expect(page.locator(".cc-plazo")).to_contain_text("30 días", timeout=8000)
    antes = cc_saldo(page)
    rid = page.evaluate("""async ([p, nro]) => (await _supabase.rpc('confirmar_recepcion', { p: { proveedor: p, nro_comprobante: nro,
        fecha: new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10), total: 20000, origen: 'manual',
        items: [{ descripcion: 'Prueba vencida', cantidad: 1, costo_unit: 20000, accion: 'solo' }] } })).data""", [CC["prov"], CC["nro"] + "-V"])
    CC["recepciones"].append(rid)
    s = cc_saldo(page)
    # La nota de crédito suelta de $ 10.000 (paso anterior) cancela primero lo más viejo: del remito vencido quedan $ 10.000
    assert float(s["vencido_30"]) - float(antes["vencido_30"]) == 10000, f"vencido 1-30: {antes['vencido_30']} → {s['vencido_30']}"
    assert float(s["al_dia"]) + float(s["vencido_30"]) + float(s["vencido_60"]) + float(s["vencido_mas"]) == float(s["saldo"]), f"los tramos no suman el saldo: {s}"
    vista(page, "cuentas")
    fila = page.locator(f".cc-fila[data-proveedor='{CC['prov']}']").first
    expect(fila.locator(".chip", has_text="vencido 1 a 30")).to_contain_text(pesos(float(s["vencido_30"])), timeout=8000)
    return f"vencido 1-30: $ {pesos(float(s['vencido_30']))} · remito impago más viejo {s['impago_desde']}"


def caja_dia(page, dia):
    """Lo que sale de la caja un día según libro_resumen (misma cuenta que conResultados de libro-calc.js)."""
    r = page.evaluate("async d => (await _supabase.rpc('libro_resumen', { p_desde: d, p_hasta: d, p_agrupar: 'day' })).data[0] || null", dia) or {}
    n = lambda k: float(r.get(k) or 0)
    return {"salio": n("pagos_proveedores") + n("compras_caja") + n("gastos") + n("retiros"), "compras": n("compras")}


def nueva_compra(page, prov, nro, fecha, total):
    rid = page.evaluate("""async ([p, nro, f, t]) => (await _supabase.rpc('confirmar_recepcion', { p: { proveedor: p, nro_comprobante: nro,
        fecha: f, total: t, origen: 'manual', items: [{ descripcion: 'Prueba caja', cantidad: 1, costo_unit: t, accion: 'solo' }] } })).data""", [prov, nro, fecha, total])
    assert rid, f"no se pudo crear la compra {nro}"
    return rid


@paso("Libro diario desde el corte: compra con proveedor no cambia la caja; un pago sí; compra sin proveedor sí")
def caja_corte(page):
    dia, antes_corte, nro = "2026-11-20", "2026-11-10", f"CC-{int(time.time())}-K"
    recs, pago = [], None
    try:
        c0 = caja_dia(page, dia)
        recs.append(nueva_compra(page, CC["prov"], nro + "1", dia, 50000))
        c1 = caja_dia(page, dia)
        assert c1["compras"] - c0["compras"] == 50000 and c1["salio"] == c0["salio"], f"compra con proveedor: {c0} → {c1}"
        pago = page.evaluate("""async ([p, d]) => (await _supabase.rpc('registrar_pago_proveedor', { p: { proveedor: p, fecha: d, monto: 20000,
            medio: 'efectivo', nota: 'Prueba e2e' } })).data""", [CC["prov"], dia])
        c2 = caja_dia(page, dia)
        assert c2["salio"] - c1["salio"] == 20000, f"pago: {c1} → {c2}"
        recs.append(nueva_compra(page, None, nro + "2", dia, 7000))
        c3 = caja_dia(page, dia)
        assert c3["salio"] - c2["salio"] == 7000, f"compra sin proveedor: {c2} → {c3}"
        movs = page.evaluate("async d => (await _supabase.rpc('libro_movimientos', { p_desde: d, p_hasta: d })).data", dia)
        compra = next(m for m in movs if m["tipo"] == "compra" and m["ref_id"] == recs[0])
        assert float(compra["egreso"]) == 0 and "a pagar" in compra["detalle"], f"renglón de la compra: {compra}"
        # antes del corte nada cambia: la compra con proveedor sigue saliendo de la caja
        v0 = caja_dia(page, antes_corte)
        recs.append(nueva_compra(page, CC["prov"], nro + "3", antes_corte, 9000))
        v1 = caja_dia(page, antes_corte)
        assert v1["salio"] - v0["salio"] == 9000, f"antes del corte: {v0} → {v1}"
    finally:
        page.evaluate("""async ([pago, recs]) => {
            if (pago) await _supabase.rpc('anular_pago_proveedor', { p_id: pago });
            for (const r of recs) await _supabase.rpc('anular_recepcion', { p_id: r });
        }""", [pago, recs])
    return "a pagar: caja igual · pago $ 20.000 sale · sin proveedor $ 7.000 sale · antes del 14/11 como siempre"


@paso("Cierre de caja: venta en efectivo 100.000 − pago a proveedor en efectivo 30.000 = 70.000 (la transferencia no cuenta)")
def caja_cierre_proveedor(page):
    dia = "2026-11-20"   # después del corte: el cierre de ese día ya descuenta los pagos a proveedores
    calc = """async ([d, inicial]) => {
        const { calcularCierre } = await import('/gestion/caja-calc.js?v=e2e');
        const { data, error } = await _supabase.rpc('caja_del_dia', { p_fecha: d });
        if (error) throw new Error(error.message);
        return { ...calcularCierre(data, inicial), ef: data.find(f => f.medio === 'efectivo') || {} };
    }"""
    venta, pagos = None, []
    try:
        antes = page.evaluate(calc, [dia, 0])
        venta = page.evaluate("""async d => (await _supabase.from('ventas').insert({ medio_pago: 'efectivo', total: 100000, costo_total: 0, ganancia: 100000,
            created_at: d + 'T15:00:00Z', notas: 'Prueba e2e cierre' }).select('id').single()).data.id""", dia)
        for medio, monto in (("efectivo", 30000), ("transferencia", 50000)):
            pagos.append(page.evaluate("""async ([p, d, medio, monto]) => (await _supabase.rpc('registrar_pago_proveedor', { p: { proveedor: p, fecha: d,
                monto, medio, nota: 'Prueba e2e' } })).data""", [CC["prov"], dia, medio, monto]))
        despues = page.evaluate(calc, [dia, 0])
        dif = page.evaluate("""async ([contado, esperado]) => (await import('/gestion/caja-calc.js?v=e2e')).leerDiferencia(contado, esperado)""",
                            [antes["esperado"] + 70000, despues["esperado"]])
    finally:
        page.evaluate("""async ([venta, pagos]) => {
            if (venta) await _supabase.from('ventas').update({ anulada: true }).eq('id', venta);
            for (const p of pagos) if (p) await _supabase.rpc('anular_pago_proveedor', { p_id: p });
        }""", [venta, pagos])
    assert despues["esperado"] - antes["esperado"] == 70000, f"esperado: {antes['esperado']} → {despues['esperado']} (tenía que subir 70.000)"
    assert float(despues["ef"].get("pagos_proveedores") or 0) - float(antes["ef"].get("pagos_proveedores") or 0) == 30000, f"efectivo: {despues['ef']}"
    assert dif["tipo"] == "ok", f"contando 70.000 más dice: {dif['texto']}"
    return f"esperado +$ 70.000 · contado igual → «{dif['texto']}» · transferencia fuera de la caja"


@paso("Recepción: 'Pagado al contado' anota el pago (con fecha de hoy aunque la factura sea de ayer) y la compra queda saldada")
def recepcion_contado(page):
    nro = f"CC-{int(time.time())}-C"
    hoy = hoy_iso(page)
    ayer = page.evaluate("d => { const f = new Date(d + 'T12:00:00Z'); f.setUTCDate(f.getUTCDate() - 1); return f.toISOString().slice(0, 10); }", hoy)
    base = float(cc_saldo(page)["saldo"])
    vista(page, "recepcion")
    page.click("button:has-text('Cargar a mano')")
    expect(page.locator("text=Revisá lo que llegó")).to_be_visible(timeout=5000)
    expect(page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']")).to_have_count(0)   # sin proveedor no aparece
    page.select_option("#recepcion-trabajo select[aria-label='Proveedor']", CC["prov"])
    expect(page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']")).to_be_visible(timeout=5000)
    page.fill("#recepcion-trabajo input[placeholder='0001-00012345']", nro)
    page.locator("#recepcion-trabajo input[placeholder='0001-00012345']").dispatch_event("change")
    page.fill("#recepcion-trabajo input[type=date]", ayer)   # la factura llegó con fecha de ayer y se paga hoy
    page.locator("#recepcion-trabajo input[type=date]").dispatch_event("change")
    page.fill(".tbl-recep input[aria-label='Descripción']", "Prueba pagado al contado")
    page.locator(".tbl-recep input[aria-label='Costo unitario']").first.click()
    page.keyboard.type("30.000")
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']").check()
    expect(page.locator("#recepcion-trabajo select[aria-label='Cómo se pagó']")).to_have_value("efectivo")
    page.click("button:has-text('Confirmar y cargar')")
    expect(page.locator("#modal-body")).to_contain_text("pagada al contado")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    expect(page.locator("#toast-container *").filter(has_text="cargada y pagada").first).to_be_visible(timeout=8000)
    rec = page.evaluate("async nro => (await _supabase.from('recepciones').select('id, total, fecha').eq('nro_comprobante', nro)).data[0]", nro)
    pend = float(page.evaluate("async id => (await _supabase.rpc('saldo_recepcion', { p_id: id })).data", rec["id"]))
    pago = page.evaluate("""async id => (await _supabase.from('pagos_aplicaciones').select('monto, pago:pagos_proveedor(id, monto, medio, anulado, fecha)')
        .eq('recepcion_id', id)).data""", rec["id"])
    saldo = float(cc_saldo(page)["saldo"])
    try:
        # a mano suma IVA 21% por defecto: 30.000 + 6.300 (lo pagado al contado es el total de la factura)
        assert float(rec["total"]) == 36300 and pend == 0, f"compra {rec} · falta pagar {pend}"
        assert len(pago) == 1 and float(pago[0]["monto"]) == 36300 and pago[0]["pago"]["medio"] == "efectivo", f"pago: {pago}"
        # la compra queda con la fecha de la factura; el pago sale de la caja de HOY (la de ayer ya se cerró)
        assert rec["fecha"] == ayer and pago[0]["pago"]["fecha"] == hoy, f"fechas: compra {rec['fecha']} (esperaba {ayer}), pago {pago[0]['pago']['fecha']} (esperaba {hoy})"
        assert saldo == base, f"el saldo del proveedor cambió: {base} → {saldo}"
        # al corregir esa carga no se ofrece "Pagado al contado" (el pago ya está hecho)
        page.locator("#recepcion-body tr", has_text=nro).locator("button:has-text('Corregir')").click()
        expect(page.locator("text=Corrigiendo la carga")).to_be_visible(timeout=8000)
        expect(page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']")).to_have_count(0)
        page.click("#recepcion-trabajo button:has-text('Cancelar')")
    finally:
        if pago:
            page.evaluate("async id => _supabase.rpc('anular_pago_proveedor', { p_id: id })", pago[0]["pago"]["id"])
        page.evaluate("async id => _supabase.rpc('anular_recepcion', { p_id: id })", rec["id"])
    return f"compra Nº {rec['id']} de $ 30.000 + IVA = $ 36.300 pagada en efectivo; saldo del proveedor sin cambios"


@paso("Recepción a mano: código + Enter, cantidad + Enter, y 3 × '1,10' pagado al contado se confirma y queda saldado")
def recepcion_enter_contado(page):
    nro = f"CC-{int(time.time())}-E"
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")   # el aviso de la prueba anterior
    vista(page, "recepcion")
    page.click("button:has-text('Cargar a mano')")
    page.select_option("#recepcion-trabajo select[aria-label='Proveedor']", CC["prov"])
    expect(page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']")).to_be_visible(timeout=5000)
    page.fill("#recepcion-trabajo input[placeholder='0001-00012345']", nro)
    page.locator("#recepcion-trabajo input[placeholder='0001-00012345']").dispatch_event("change")
    page.locator(".tbl-recep input[aria-label='Código']").first.click()
    page.keyboard.type("E2E-ENTER")
    page.keyboard.press("Enter")                       # → cantidad
    page.keyboard.type("3")
    page.keyboard.press("Enter")                       # → código del renglón siguiente (queda uno vacío abajo)
    expect(page.locator(".tbl-recep tbody tr")).to_have_count(2)
    page.fill(".tbl-recep input[aria-label='Descripción']", "Prueba Enter al contado")
    costo = page.locator(".tbl-recep input[aria-label='Costo unitario']").first
    costo.click()
    page.keyboard.type("1,10")                         # 3 × 1,10 en JavaScript = 3,3000000000000003
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    page.locator("#recepcion-trabajo input[aria-label='Suma IVA 21%']").uncheck()   # remito sin IVA: el total es la suma
    page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']").check()
    # El renglón vacío del final (el que deja el Enter) no traba la carga
    expect(page.locator("button:has-text('Confirmar y cargar')")).to_be_enabled(timeout=3000)
    page.click("button:has-text('Confirmar y cargar')")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    expect(page.locator("#toast-container *").filter(has_text=re.compile("cargada|no se guardó")).first).to_be_visible(timeout=8000)
    rec = page.evaluate("async nro => (await _supabase.from('recepciones').select('id, total, recepcion_items(id)').eq('nro_comprobante', nro)).data[0]", nro)
    try:
        assert rec, "la compra no se guardó"
        pend = float(page.evaluate("async id => (await _supabase.rpc('saldo_recepcion', { p_id: id })).data", rec["id"]))
        assert len(rec["recepcion_items"]) == 1, f"se guardaron {len(rec['recepcion_items'])} renglones (el vacío no va)"
        assert float(rec["total"]) == 3.3 and pend == 0, f"compra {rec['total']}, falta pagar {pend}"
        assert "y pagada" in page.locator("#toast-container").inner_text(), "no avisó que quedó pagada"
    finally:
        if rec:
            page.evaluate("""async id => { const a = (await _supabase.from('pagos_aplicaciones').select('pago_id').eq('recepcion_id', id)).data || [];
                for (const x of a) await _supabase.rpc('anular_pago_proveedor', { p_id: x.pago_id });
                await _supabase.rpc('anular_recepcion', { p_id: id }); }""", rec["id"])
    return f"compra de $ 3,30 con 1 renglón, pagada al contado y saldada"


def limpiar_avisos(page):
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")


def manual_con_proveedor(page, prov, nro=None):
    vista(page, "recepcion")
    page.click("button:has-text('Cargar a mano')")
    page.select_option("#recepcion-trabajo select[aria-label='Proveedor']", prov)
    expect(page.locator("#recepcion-trabajo input[aria-label='Pagado al contado']")).to_be_visible(timeout=5000)
    if nro:
        page.fill("#recepcion-trabajo input[placeholder='0001-00012345']", nro)
        page.locator("#recepcion-trabajo input[placeholder='0001-00012345']").dispatch_event("change")


@paso("Proveedores → Editar 'Precio que figura en la factura': DM en Lista precarga el precio de lista; en Neto, el neto")
def recepcion_dm_lista(page):
    # Un artículo de DM de la base local (datos de prueba: el seed o la lista del robot simulado) con lista ≠ neto
    art = page.evaluate("""async () => (await _supabase.from('precios_distribuidor').select('codigo, precio_lista, precio_neto')
        .eq('distribuidor', 'dm').eq('activo', true).not('precio_lista', 'is', null).not('precio_neto', 'is', null).order('id').limit(20)).data
        .find(a => Number(a.precio_lista) !== Number(a.precio_neto))""")
    assert art, "no hay artículos de DM con precio de lista y neto en la base local"

    def costo_con(precio):
        limpiar_avisos(page)
        vista(page, "proveedores")
        tarjeta = page.locator(".prov-card", has=page.locator("h3", has_text=re.compile(r"^DM$", re.I)))
        tarjeta.locator("button", has_text="Editar").click()
        sel = page.locator("#modal-body select[aria-label='Precio que figura en la factura']")
        expect(sel).to_be_visible(timeout=5000)
        expect(page.locator("#modal-body")).to_contain_text("Neto (con mi descuento)")
        sel.select_option(precio)
        page.click("#modal-foot button:has-text('Guardar')")
        expect(page.locator("#toast-container *").filter(has_text="Proveedor guardado").first).to_be_visible(timeout=5000)
        manual_con_proveedor(page, "dm")
        page.locator(".tbl-recep input[aria-label='Código']").first.click()
        page.keyboard.type(art["codigo"])
        page.keyboard.press("Enter")
        costo = page.locator(".tbl-recep input[aria-label='Costo unitario']").first
        expect(costo).not_to_have_value("", timeout=5000)
        valor = costo.input_value()
        page.click("#recepcion-trabajo button:has-text('Cancelar')")
        return valor
    neto = costo_con("neto")
    lista = costo_con("lista")   # queda como la deja docs/gestion-v20.sql
    guardado = page.evaluate("async () => (await _supabase.from('proveedores').select('factura_precio').eq('slug', 'dm')).data[0].factura_precio")
    assert float(neto) == float(art["precio_neto"]), f"con Neto precargó {neto} (esperado {art['precio_neto']})"
    assert float(lista) == float(art["precio_lista"]), f"con Lista precargó {lista} (esperado {art['precio_lista']})"
    assert guardado == "lista", f"quedó guardado {guardado}"
    return f"{art['codigo']}: Neto → {neto} · Lista → {lista}"


@paso("Recepción a mano: Total de la factura = subtotal + IVA 21% + percepciones; se guarda así y al corregir sigue con IVA")
def recepcion_iva(page):
    nro = f"IVA-{int(time.time())}"
    limpiar_avisos(page)
    manual_con_proveedor(page, "dm", nro)
    page.fill(".tbl-recep input[aria-label='Descripción']", "Artículo de prueba IVA")
    page.locator(".tbl-recep input[aria-label='Cantidad']").first.click()
    page.keyboard.press("Control+a")
    page.keyboard.type("3")
    page.locator(".tbl-recep input[aria-label='Costo unitario']").first.click()
    page.keyboard.type("14.979")                         # precio inventado
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    iva = page.locator("#recepcion-trabajo input[aria-label='Suma IVA 21%']")
    perc = page.locator("#recepcion-trabajo input[aria-label='Percepciones / otros impuestos']")
    bloque = page.locator(".recep-factura")
    expect(iva).to_be_checked()                          # a mano, marcada por defecto
    expect(bloque).to_contain_text("44.937,00")          # 3 × 14.979
    expect(bloque).to_contain_text("9.436,77")           # IVA 21%
    expect(bloque).to_contain_text("54.373,77")          # 44.937 × 1,21
    perc.click()
    page.keyboard.type("500,50")
    expect(bloque).to_contain_text("54.874,27")          # se actualiza mientras escribe
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    bloque.screenshot(path=str(CAPTURAS / "recepcion_total_factura.png"))
    page.click("button:has-text('Confirmar y cargar')")
    expect(page.locator("#modal-body")).to_contain_text("54.874,27")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    expect(page.locator("#toast-container *").filter(has_text="cargada").first).to_be_visible(timeout=8000)
    rec = page.evaluate("async nro => (await _supabase.from('recepciones').select('id, total').eq('nro_comprobante', nro)).data[0]", nro)
    try:
        assert rec and float(rec["total"]) == 54874.27, f"total guardado: {rec}"
        # Corregir: se reabre con el IVA marcado y las percepciones; cambiar la cantidad recalcula el total
        limpiar_avisos(page)
        page.locator("#recepcion-body tr", has_text=nro).locator("button:has-text('Corregir')").click()
        expect(page.locator("text=Corrigiendo la carga")).to_be_visible(timeout=8000)
        expect(iva).to_be_checked()
        expect(perc).to_have_value("500,5")
        expect(bloque).to_contain_text("54.874,27")
        cant = page.locator(".tbl-recep input[aria-label='Cantidad']").first
        cant.click()
        page.keyboard.press("Control+a")
        page.keyboard.type("2")
        page.keyboard.press("Tab")
        page.wait_for_timeout(300)
        expect(bloque).to_contain_text("36.749,68")      # 29.958 + 6.291,18 + 500,50
        page.click("button:has-text('Guardar corrección')")
        page.click("#modal-foot button:has-text('Sí, cargar')")
        expect(page.locator("#toast-container *").filter(has_text="Carga corregida").first).to_be_visible(timeout=8000)
        nuevo = page.evaluate("async nro => (await _supabase.from('recepciones').select('id, total').eq('nro_comprobante', nro).order('id', { ascending: false })).data[0]", nro)
        assert float(nuevo["total"]) == 36749.68, f"total después de corregir: {nuevo}"
    finally:
        page.evaluate("""async nro => { const r = (await _supabase.from('recepciones').select('id').eq('nro_comprobante', nro)).data || [];
            for (const x of r) await _supabase.rpc('anular_recepcion', { p_id: x.id }); }""", nro)
    return "3 × 14.979 = 44.937 + IVA 9.436,77 + percepciones 500,50 = 54.874,27; corregida a 2 u. = 36.749,68"


@paso("Recepción por foto: sin IVA marca 'Suma IVA 21%'; si el total leído no coincide se toma el de la factura y avisa")
def recepcion_ia_total(page):
    # La lectura con IA se simula (no gasta): factura de prueba 2 × 1.000 sin IVA, con total impreso 2.500
    datos = {"datos": {"tipo_documento": "factura", "numero": f"IA-{int(time.time())}", "fecha": None, "subtotal": 2000, "iva": 420,
                       "total": 2500, "precios_con_iva": False, "advertencias": [],
                       "renglones": [{"codigo": "", "descripcion": "Artículo de prueba", "cantidad": 2, "precio_unitario": 1000, "legible": True, "nota": None}]},
             "uso": None}
    responder = lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(datos))
    page.route("**/functions/v1/leer-factura", responder)
    pdf = CAPTURAS / "factura_prueba.pdf"
    pdf.write_bytes(b"%PDF-1.4 prueba")
    try:
        limpiar_avisos(page)
        vista(page, "recepcion")
        page.click("button:has-text('Cargar factura o remito')")
        page.locator("#recepcion-trabajo input[type=file]").set_input_files(str(pdf))
        page.click("button:has-text('Leer la factura')")
        expect(page.locator("text=Revisá lo que llegó")).to_be_visible(timeout=8000)
        expect(page.locator("#recepcion-trabajo input[aria-label='Suma IVA 21%']")).to_be_checked()
        aviso = page.locator(".recep-factura .aviso")
        total = page.locator(".recep-factura-total")
        expect(aviso).to_contain_text("Se tomó el total de la factura")
        expect(aviso).to_contain_text("2.500,00")
        expect(aviso).to_contain_text("2.420,00")
        expect(total).to_contain_text("2.500,00")        # se guarda el total impreso
        perc = page.locator("#recepcion-trabajo input[aria-label='Percepciones / otros impuestos']")
        perc.fill("-80")                                  # negativo: en rojo y no se suma
        expect(perc).to_have_class(re.compile(r"input-mal"))
        expect(total).to_contain_text("2.420,00")        # tocó percepciones: se recalcula sin sumar el -80
        perc.fill("80")
        expect(perc).not_to_have_class(re.compile(r"input-mal"))
        page.keyboard.press("Tab")
        expect(aviso).to_have_count(0, timeout=3000)     # 2.000 + 420 + 80 = lo que dice la factura
        expect(page.locator(".recep-factura")).to_contain_text("2.500,00")
        page.click("#recepcion-trabajo button:has-text('Cancelar')")
    finally:
        page.unroute("**/functions/v1/leer-factura", responder)
    return "IVA marcado; toma $ 2.500 de la factura y avisa (renglones $ 2.420); '-80' en rojo sin sumar; con 80 coincide y el aviso se va"


@paso("Cuentas corrientes: el detalle no muestra textos sueltos ('null')")
def cc_sin_null(page):
    page.keyboard.press("Escape")
    vista(page, "cuentas")
    fila = page.locator(f".cc-fila[data-proveedor='{CC['prov']}']").first
    expect(page.locator(".cc-fila").first).to_be_visible(timeout=8000)
    if not fila.is_visible():
        page.click(".cc-sin-saldo summary")   # el proveedor no debe nada: está en "Proveedores sin deuda"
    fila.click()
    expect(page.locator("#cc-detalle h3").first).to_have_text(re.compile("Cromosol", re.I), timeout=8000)
    sueltos = page.evaluate("[...document.getElementById('cc-detalle').childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent)")
    assert not sueltos, f"textos sueltos en el detalle: {sueltos}"
    return "sin textos sueltos"


@paso("Cuentas corrientes en el celular (390px) y limpieza de la prueba")
def cc_celular(page):
    page.set_viewport_size({"width": 390, "height": 844})
    malas = []
    try:
        vista(page, "cuentas")
        page.wait_for_timeout(400)
        if page.evaluate("document.documentElement.scrollWidth") > 395:
            malas.append("lista")
        page.screenshot(path=str(CAPTURAS / "celular_cuentas.png"))
        cc_abrir(page)
        page.wait_for_timeout(400)
        if page.evaluate("document.documentElement.scrollWidth") > 395:
            malas.append("detalle")
        page.screenshot(path=str(CAPTURAS / "celular_cuentas_detalle.png"), full_page=True)
        page.click("#cc-pagar")
        page.wait_for_timeout(300)
        if page.evaluate("document.documentElement.scrollWidth") > 395:
            malas.append("pago")
        page.screenshot(path=str(CAPTURAS / "celular_cuentas_pago.png"))
        page.keyboard.press("Escape")
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
        cc_limpiar(page)   # deja la cuenta como estaba: nota anulada, compras de prueba anuladas, sin plazo
    final = float(cc_saldo(page)["saldo"])
    assert not malas, "se corre de costado: " + ", ".join(malas)
    assert final == CC["base"], f"la cuenta quedó en {final} (antes {CC['base']})"
    return "lista, detalle y pago entran en 390px; cuenta limpia"


# ── Facturas del resumen del proveedor que no están cargadas, factura por total y plazo sugerido (gestion/cuentas.js) ──
# Proveedor del seed sin compras; el resumen que leen los robots se simula (datos inventados) interceptando la consulta.
SC = {"prov": "tytsa", "nombre": "TyT"}
SC_RESUMEN = [{"fecha_lectura": "2026-12-01T09:00:00Z", "saldo_segun_proveedor": 222600, "detalle": [
    {"comprobante": "FC A 0003-00000501", "tipo": "FC A", "numero": "0003-00000501", "fecha": "2026-11-03", "vence": "2026-12-03", "total": 121000, "saldo": 121000},
    {"comprobante": "FC A 0003-00000502", "tipo": "FC A", "numero": "0003-00000502", "fecha": "2026-11-10", "vence": "2026-12-10", "total": 72600, "saldo": 72600},
    {"comprobante": "NC A 0003-00000040", "tipo": "NC A", "numero": "0003-00000040", "fecha": "2026-11-12", "vence": "2026-11-12", "total": 12100, "saldo": -12100},
    {"comprobante": "FC A 0003-00000503", "tipo": "FC A", "numero": "0003-00000503", "fecha": "2026-11-20", "vence": "2026-12-20", "total": 41100, "saldo": 41100}]}]


def sc_resumen(route):
    datos = SC_RESUMEN if f"proveedor=eq.{SC['prov']}" in route.request.url else []
    route.fulfill(status=200, content_type="application/json", body=json.dumps(datos))


def sc_limpiar(page):
    """Saca lo que dejó esta prueba en la cuenta de TyT (también si una corrida anterior se cortó)."""
    page.evaluate("""async p => {
        const notas = (await _supabase.from('notas_proveedor').select('id').eq('proveedor', p).like('motivo', '%del resumen del proveedor').eq('anulado', false)).data || [];
        for (const x of notas) await _supabase.rpc('anular_nota_proveedor', { p_id: x.id });
        const recs = (await _supabase.from('recepciones').select('id').eq('proveedor', p).or('nro_comprobante.like.*0003-*,nro_comprobante.like.SC*,nro_comprobante.is.null')).data || [];
        for (const x of recs) await _supabase.rpc('anular_recepcion', { p_id: x.id });
        await _supabase.from('proveedores').update({ plazo_dias: null }).eq('slug', p);
    }""", SC["prov"])


def sc_abrir(page):
    vista(page, "cuentas")
    fila = page.locator(f".cc-fila[data-proveedor='{SC['prov']}']").first
    expect(page.locator(".cc-fila").first).to_be_visible(timeout=8000)
    if not fila.is_visible():
        page.click(".cc-sin-saldo summary")
    fila.click()
    expect(page.locator("#cc-detalle h3").first).to_have_text(re.compile(SC["nombre"], re.I), timeout=8000)


def sc_recs(page, nro):
    return page.evaluate("async ([p, n]) => (await _supabase.from('recepciones').select('id, total, fecha, recepcion_items(accion, producto_id, cantidad)').eq('proveedor', p).eq('nro_comprobante', n)).data", [SC["prov"], nro])


def sc_productos(page):
    return page.evaluate("async () => (await _supabase.from('productos').select('id', { count: 'exact', head: true })).count")


def sc_toast(page, texto):
    expect(page.locator("#toast-container *").filter(has_text=texto).first).to_be_visible(timeout=8000)
    limpiar_avisos(page)


@paso("Cuentas corrientes: 'Facturas que el proveedor tiene y vos no cargaste' (una, todas, sin repetir) y nota de crédito del resumen")
def sc_facturas(page):
    page.goto(f"{BASE}/gestion.html")
    page.wait_for_load_state("networkidle")
    page.route("**/rest/v1/resumenes_proveedor*", sc_resumen)
    sc_limpiar(page)
    productos = sc_productos(page)
    sc_abrir(page)
    facturas = page.locator("#cc-sc-facturas li")
    expect(facturas).to_have_count(3)
    expect(page.locator("#cc-sc-notas li")).to_have_count(1)
    expect(page.locator("#cc-sc-todas")).to_contain_text("3 facturas")
    page.screenshot(path=str(CAPTURAS / "cuentas_facturas_sin_cargar.png"), full_page=True)
    # Una sola: queda como compra con su número, fecha y total, y un renglón que no toca el stock
    facturas.filter(has_text="0003-00000501").locator("button").click()
    expect(page.locator("#modal-title")).to_contain_text("Cargar como compra")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    sc_toast(page, "1 factura cargada")
    r = sc_recs(page, "FC A 0003-00000501")
    assert len(r) == 1 and float(r[0]["total"]) == 121000 and r[0]["fecha"] == "2026-11-03", f"compra guardada: {r}"
    assert all(it["accion"] == "solo" and it["producto_id"] is None for it in r[0]["recepcion_items"]), f"renglones: {r[0]['recepcion_items']}"
    expect(facturas).to_have_count(2)
    expect(page.locator("#cc-movs tr.cc-compra", has_text="0003-00000501")).to_be_visible()
    # Otra pestaña carga la 502 mientras esta sigue mostrándola: "Cargar todas" no la repite
    page.evaluate("""async p => _supabase.rpc('confirmar_recepcion', { p: { proveedor: p, nro_comprobante: '0003-00000502', fecha: '2026-11-10', total: 72600,
        origen: 'manual', items: [{ descripcion: 'Otra pestaña', cantidad: 1, costo_unit: 72600, accion: 'solo' }] } })""", SC["prov"])
    page.click("#cc-sc-todas")
    page.click("#modal-foot button:has-text('Sí, cargar')")
    sc_toast(page, "1 ya estaba cargada")
    assert len(sc_recs(page, "FC A 0003-00000502")) == 0, "se repitió la 0003-00000502"
    assert len(sc_recs(page, "FC A 0003-00000503")) == 1, "no se cargó la 0003-00000503"
    expect(page.locator("#cc-sc-facturas")).to_have_count(0)
    # La nota de crédito del resumen baja el saldo
    page.locator("#cc-sc-notas button").click()
    page.click("#modal-foot button:has-text('Sí, cargar')")
    sc_toast(page, "1 nota cargada")
    expect(page.locator("#cc-sin-cargar-ok")).to_be_visible(timeout=8000)
    saldo = float(page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p).saldo", SC["prov"]))
    assert saldo == 121000 + 72600 + 41100 - 12100, f"saldo: {saldo}"
    expect(page.locator("#cc-resumen-saldos")).to_contain_text("Diferencia $ 0")
    assert sc_productos(page) == productos, "cambió la cantidad de productos"
    return f"3 facturas + 1 nota → saldo $ {pesos(saldo)} igual al del proveedor; la cargada en otra pestaña no se repitió"


@paso("Cuentas corrientes: 'Según su resumen, el plazo es 30 días' → Aplicar guarda el plazo")
def sc_plazo(page):
    expect(page.locator("#cc-plazo-sugerido")).to_contain_text("30 días")
    page.click("#cc-plazo-aplicar")
    expect(page.locator(".cc-plazo")).to_contain_text("Plazo de pago: 30 días", timeout=8000)
    expect(page.locator("#cc-plazo-sugerido")).to_have_count(0)
    plazo = page.evaluate("async p => (await _supabase.from('proveedores').select('plazo_dias').eq('slug', p)).data[0].plazo_dias", SC["prov"])
    assert plazo == 30, f"plazo guardado: {plazo}"
    return "plazo 30 días guardado"


@paso("Cuentas corrientes: 'Agregar factura por total' (sin renglones), sin repetir el número")
def sc_por_total(page):
    def abrir_y_escribir(total, nro):
        page.click("#cc-factura-total")
        expect(page.locator("#modal-title")).to_contain_text("Factura de")
        page.locator("#modal-body input[aria-label='Total de la factura con IVA']").click()
        page.keyboard.type(total)
        page.fill("#modal-body input[aria-label='Número de factura']", nro)
        page.click("#modal-foot button:has-text('Guardar factura')")
    antes = float(page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p).saldo", SC["prov"]))
    abrir_y_escribir("50.000", "SC-0001-00009999")
    sc_toast(page, "Factura de $ 50.000 cargada")
    r = sc_recs(page, "SC-0001-00009999")
    assert len(r) == 1 and float(r[0]["total"]) == 50000 and r[0]["recepcion_items"][0]["accion"] == "solo", f"guardada: {r}"
    expect(page.locator("#cc-saldo")).to_contain_text(pesos(antes + 50000))
    # El mismo número escrito distinto no entra dos veces
    abrir_y_escribir("50.000", "SC 1-9999")
    sc_toast(page, "ya está cargada")
    page.keyboard.press("Escape")
    assert len(page.evaluate("async p => (await _supabase.from('recepciones').select('id').eq('proveedor', p).like('nro_comprobante', 'SC%')).data", SC["prov"])) == 1, "se repitió la factura"
    # Sin número y mismo total del mismo día: avisa; con un segundo Guardar se carga igual
    abrir_y_escribir("50.000", "")
    expect(page.locator("#cc-ft-aviso")).to_be_visible()
    page.click("#modal-foot button:has-text('Guardar factura')")
    sc_toast(page, "Factura de $ 50.000 cargada")
    final = float(page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p).saldo", SC["prov"]))
    assert final == antes + 100000, f"saldo {final}, esperado {antes + 100000}"
    return f"saldo $ {pesos(antes)} → $ {pesos(final)}; el número repetido se frenó; sin número avisó antes"


@paso("Cuentas corrientes: facturas sin cargar en el celular (390px) y limpieza de la prueba")
def sc_celular(page):
    page.set_viewport_size({"width": 390, "height": 844})
    try:
        sc_limpiar(page)
        sc_abrir(page)
        expect(page.locator("#cc-sc-facturas li")).to_have_count(3)
        page.wait_for_timeout(300)
        ancho = page.evaluate("document.documentElement.scrollWidth")
        page.screenshot(path=str(CAPTURAS / "celular_cuentas_facturas_sin_cargar.png"), full_page=True)
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
        sc_limpiar(page)
        page.unroute("**/rest/v1/resumenes_proveedor*", sc_resumen)
    saldo = float(page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p).saldo", SC["prov"]))
    assert ancho <= 395, f"se corre de costado ({ancho}px)"
    assert saldo == 0, f"la cuenta de prueba quedó en {saldo}"
    return "entra en 390px; cuenta de prueba limpia"


@paso("Celular: Buscar y vender y Proveedores sin correrse de costado")
def celular(page):
    page.set_viewport_size({"width": 390, "height": 844})
    malas = []
    for v in ("mostrador", "proveedores"):
        vista(page, v)
        page.wait_for_timeout(500)
        ancho = page.evaluate("document.documentElement.scrollWidth")
        page.screenshot(path=str(CAPTURAS / f"celular_{v}.png"))
        if ancho > 395:
            malas.append(f"{v} ({ancho}px)")
    page.set_viewport_size({"width": 1366, "height": 900})
    assert not malas, "se corre de costado: " + ", ".join(malas)
    return "entra en 390px (capturas en dev/e2e/capturas)"


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page(viewport={"width": 1366, "height": 900})
        page.on("pageerror", lambda e: errores.append(f"JS: {e}"))
        page.on("console", lambda m: m.type == "error" and not any(x in m.text for x in ("frame-ancestors", "X-Frame")) and errores.append(f"consola: {m.text[:200]}"))
        for f in (entrar, francar, gomez, liqui, reposiciones, mello, joel_dolares, cotizacion, busqueda, filtros, ganancia, a_mano, tipeo, resaltado,
                  gasto_miles, caja_miles, corregir_carga, ventas_mil, comparar_barato, cobrar_lento, anular_sin_respaldo, admin_xss,
                  cc_compra, cc_pago, cc_nota, cc_libro, cc_anular, cc_vencido, caja_corte, caja_cierre_proveedor, recepcion_contado, recepcion_enter_contado,
                  recepcion_dm_lista, recepcion_iva, recepcion_ia_total, cc_sin_null, cc_celular,
                  sc_facturas, sc_plazo, sc_por_total, sc_celular, celular):
            f(page)
        b.close()
    ok = sum(1 for _, bien, _ in resultados if bien)
    print(f"\nNuevas funciones: {ok}/{len(resultados)} OK\n")
    for n, bien, d in resultados:
        print(f"{'OK   ' if bien else 'FALLA'} {n} — {d}")
    print(f"\nErrores de consola/JS: {len(errores)}")
    for e in errores[:20]:
        print("  " + e)
    sys.exit(0 if ok == len(resultados) and not errores else 1)


if __name__ == "__main__":
    main()
