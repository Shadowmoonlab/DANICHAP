"""Prueba de punta a punta del pedido de Daniel del 02/12 (docs/gestion-v23.sql): Recepción (buscar y corregir cargas
viejas), Distrisuper con dos cuentas, libro de cheques, avisos de vencimiento, resumen en PDF, descuento por pronto pago
e impresión del estado de cuenta. Contra el ambiente local (npm run dev), con datos FICTICIOS que limpia al terminar.
Uso: python dev/e2e/v23.py
"""
import json
import re
import sys
import time

from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:8080"
resultados, errores = [], []
MARCA = f"E2E23-{int(time.time())}"
CH1, CH2 = MARCA[-8:], str(int(MARCA[-8:]) + 1)   # nº de cheque distinto en cada corrida (los rechazados quedan en el libro)
PROV = "almas"            # proveedor del seed sin compras: cheques, descuento y vencimientos
PROV_NOMBRE = "Almas"


def paso(nombre):
    def envolver(fn):
        def correr(page):
            try:
                resultados.append((nombre, True, fn(page) or ""))
            except Exception as e:  # noqa: BLE001
                import traceback; traceback.print_exc()
                resultados.append((nombre, False, f"{type(e).__name__}: {str(e).splitlines()[0][:230]}"))
        return correr
    return envolver


def vista(page, v):
    page.click(f".tab[data-view='{v}']")
    page.wait_for_load_state("networkidle")


def limpiar_avisos(page):
    page.evaluate("document.querySelectorAll('#toast-container > *').forEach(t => t.remove())")


def ver_toast(page, texto):
    expect(page.locator("#toast-container *").filter(has_text=texto).first).to_be_visible(timeout=8000)
    limpiar_avisos(page)


def compra(page, prov, nro, fecha, total):
    rid = page.evaluate("""async ([p, nro, f, t]) => { const r = await _supabase.rpc('confirmar_recepcion', { p: { proveedor: p, nro_comprobante: nro,
        fecha: f, total: t, origen: 'manual', items: [{ descripcion: 'Prueba e2e v23', cantidad: 1, costo_unit: t, accion: 'solo' }] } });
        if (r.error) throw new Error(r.error.message); return r.data; }""", [prov, nro, fecha, total])
    assert rid, f"no se pudo crear la compra {nro}"
    return rid


def saldo(page, prov=PROV):
    return float(page.evaluate("async p => (await _supabase.rpc('cc_proveedores', {})).data.find(x => x.proveedor === p).saldo", prov))


def limpiar(page):
    """Saca todo lo que deja esta prueba (también de una corrida anterior que se cortó)."""
    page.evaluate("""async p => {
        const pagos = (await _supabase.from('pagos_proveedor').select('id').eq('proveedor', p).eq('anulado', false)).data || [];
        for (const x of pagos) await _supabase.rpc('anular_pago_proveedor', { p_id: x.id });
        const notas = (await _supabase.from('notas_proveedor').select('id').eq('proveedor', p).eq('anulado', false)).data || [];
        for (const x of notas) await _supabase.rpc('anular_nota_proveedor', { p_id: x.id });
        const recs = (await _supabase.from('recepciones').select('id').like('nro_comprobante', 'E2E23-%')).data || [];
        for (const x of recs) await _supabase.rpc('anular_recepcion', { p_id: x.id });
        await _supabase.from('proveedores').update({ plazo_dias: null, descuentos: [] }).eq('slug', p);
    }""", PROV)


def abrir_cuenta(page, prov, nombre):
    vista(page, "cuentas")
    expect(page.locator("#cc-buscar")).to_be_visible(timeout=8000)
    page.wait_for_load_state("networkidle")
    # Con el buscador (lo escrito queda al volver a la lista): aparece aunque esté dentro de "Proveedores sin deuda"
    page.fill("#cc-buscar", nombre)
    page.locator(f".cc-fila[data-proveedor='{prov}']").first.click()
    expect(page.locator("#cc-detalle h3").first).to_have_text(re.compile(nombre, re.I), timeout=8000)


@paso("Entrar al panel")
def entrar(page):
    page.goto(f"{BASE}/login.html")
    page.evaluate("localStorage.setItem('danichap-dev-usuario', 'admin')")
    page.goto(f"{BASE}/gestion.html")
    page.wait_for_load_state("networkidle")
    expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
    limpiar(page)


@paso("1+2. Recepción: la factura de DM del 01/12 sigue apareciendo aunque después se carguen 45 facturas; se busca por proveedor, número y fecha")
def recepcion_buscar(page):
    dm = compra(page, "dm", f"{MARCA}-DM", "2026-12-01", 12345)
    # Como "Cargar todas" del resumen de un proveedor: 45 facturas viejas cargadas DESPUÉS
    page.evaluate("""async ([m]) => { for (let i = 0; i < 45; i++) await _supabase.rpc('confirmar_recepcion', { p: { proveedor: 'cromosol',
        nro_comprobante: `${m}-C${i}`, fecha: '2026-10-05', total: 100 + i, origen: 'manual',
        items: [{ descripcion: 'Prueba e2e v23', cantidad: 1, costo_unit: 100 + i, accion: 'solo' }] } }); }""", [MARCA])
    vista(page, "recepcion")
    fila_dm = page.locator("#recepcion-body tr", has_text=f"{MARCA}-DM")
    expect(fila_dm).to_be_visible(timeout=8000)
    # Filtro por proveedor: solo DM
    page.select_option("#recep-f-prov", "dm")
    expect(fila_dm).to_be_visible(timeout=8000)
    expect(page.locator("#recepcion-body tr", has_text=f"{MARCA}-C1")).to_have_count(0)
    # Por número (parte del número) en todos los proveedores
    page.select_option("#recep-f-prov", "")
    page.fill("#recep-f-nro", f"{MARCA}-C4")
    expect(page.locator("#recepcion-body tr")).to_have_count(6, timeout=8000)   # C4 y C40..C44
    # Por fechas: el 05/10 no trae la de DM
    page.fill("#recep-f-nro", MARCA)
    page.fill("#recep-f-desde", "2026-10-01")
    page.fill("#recep-f-hasta", "2026-10-31")
    expect(page.locator("#recepcion-body tr", has_text="-C0")).to_be_visible(timeout=8000)
    expect(fila_dm).to_have_count(0)
    # Un número que no existe
    page.fill("#recep-f-nro", "NO-EXISTE-%_")
    expect(page.locator("#recepcion-body")).to_contain_text("No hay cargas con ese filtro", timeout=8000)
    page.click("#recep-f-limpiar")
    expect(page.locator("#recep-f-nro")).to_have_value("")
    # Corregir la de DM
    page.select_option("#recep-f-prov", "dm")
    fila_dm.locator("button", has_text="Corregir").click()
    expect(page.locator("#recepcion-trabajo")).to_contain_text(f"Corrigiendo la carga Nº {dm}", timeout=8000)
    page.click("#recepcion-trabajo button:has-text('Cancelar')")
    page.click("#recep-f-limpiar")
    return f"carga Nº {dm} de DM visible con 45 cargas posteriores; filtros por proveedor, número y fechas; se abre para corregir"


# Resumen de Distrisuper simulado (datos inventados): dos cuentas, como lo trae el robot (condicion PPAL / DS)
DS_RESUMEN = [{"fecha_lectura": "2026-12-01T09:00:00Z", "saldo_segun_proveedor": 3000, "datos": {}, "detalle": [
    {"comprobante": "FA-E2E000101", "fecha": "2026-11-03", "total": 1000, "saldo": 1000, "condicion": "PPAL", "empresa": "DIMES"},
    {"comprobante": "FA-E2E000102", "fecha": "2026-11-10", "total": 1500, "saldo": 1500, "condicion": "DS", "empresa": "DIMES"},
    {"comprobante": "FA-E2E000103", "fecha": "2026-11-12", "total": 500, "saldo": 500, "condicion": "PPAL", "empresa": "DIMES"}]}]


def ds_resumen(route):
    if route.request.method != "GET":
        return route.continue_()
    datos = DS_RESUMEN if "proveedor=eq.distrisuper" in route.request.url else []
    route.fulfill(status=200, content_type="application/json", body=json.dumps(datos))


@paso("3. Distrisuper: resumen y 'facturas sin cargar' separados en Cuenta principal y Cuenta DS, con subtotales y total")
def distrisuper_cuentas(page):
    page.route("**/rest/v1/resumenes_proveedor*", ds_resumen)
    try:
        abrir_cuenta(page, "distrisuper", "Distrisuper")
        sc = page.locator("#cc-sin-cargar")
        expect(sc.locator(".cc-cuenta")).to_have_count(2)
        expect(sc.locator(".cc-cuenta").nth(0)).to_contain_text("Cuenta principal")
        expect(sc.locator(".cc-cuenta").nth(0)).to_contain_text("$ 1.500")
        expect(sc.locator(".cc-cuenta").nth(1)).to_contain_text("Cuenta DS")
        expect(sc.locator(".cc-cuenta").nth(1)).to_contain_text("$ 1.500")
        expect(sc.locator(".cc-cuenta-total")).to_contain_text("$ 3.000")
        expect(page.locator("#cc-sc-facturas li")).to_have_count(3)
        res = page.locator("#cc-resumen")
        res.locator("summary").first.click() if not res.locator(".cc-cuenta").first.is_visible() else None
        expect(res.locator(".cc-cuenta")).to_have_count(2)
        page.screenshot(path="dev/e2e/capturas/v23_distrisuper_cuentas.png", full_page=True)
    finally:
        page.unroute("**/rest/v1/resumenes_proveedor*", ds_resumen)
    return "2 cuentas con subtotal $ 1.500 cada una y total $ 3.000"


def pagar(page, monto, medio="efectivo", numero="", banco="", emisor="propio", cobro=""):
    page.click("#cc-pagar")
    expect(page.locator("#modal-title")).to_contain_text("Pago a")
    page.locator("#modal-body input[aria-label='Monto del pago']").click()
    page.keyboard.type(monto)
    page.select_option("#modal-body select[aria-label='Cómo pagaste']", medio)
    if medio in ("cheque", "echeq"):
        page.fill("#modal-body input[aria-label='Número de cheque']", numero)
        page.fill("#modal-body input[aria-label='Banco del cheque']", banco)
        page.select_option("#modal-body select[aria-label='De quién es el cheque']", emisor)
        if cobro:
            page.fill("#modal-body input[aria-label='Fecha de cobro del cheque']", cobro)


@paso("4. Libro de cheques: pago con cheque (número, banco, de un tercero), cobrado y rechazado (vuelve la deuda)")
def cheques(page):
    limpiar(page)
    compra(page, PROV, f"{MARCA}-CH", "2026-11-20", 50000)
    abrir_cuenta(page, PROV, PROV_NOMBRE)
    pagar(page, "30.000", "cheque", CH1, "Banco Ficticio", "tercero", "2026-12-15")
    page.click("#modal-foot button:has-text('Guardar pago')")
    ver_toast(page, "Pago Nº")
    pagar(page, "20.000", "echeq", CH2, "Banco Prueba", "propio", "2026-12-10")
    page.click("#modal-foot button:has-text('Guardar pago')")
    ver_toast(page, "Pago Nº")
    assert saldo(page) == 0, f"saldo después de los cheques: {saldo(page)}"
    page.click("#cc-detalle .cc-volver")
    page.click("#cc-cheques")
    pend = page.locator("#cc-cheques-pendientes li")
    expect(pend.filter(has_text=CH1)).to_be_visible(timeout=8000)
    # El más cercano a cobrar primero (10/12 antes que 15/12)
    primero = pend.first.inner_text()
    assert CH2 in primero, f"orden por fecha de cobro: {primero}"
    fila = pend.filter(has_text=CH1)
    expect(fila).to_contain_text("Banco Ficticio")
    expect(fila).to_contain_text("de un tercero")
    expect(fila).to_contain_text("se cobra el 15/12/26")
    fila.locator("button", has_text="Cobrado").click()
    page.click("#modal-foot button:has-text('Sí, cobrado')")
    ver_toast(page, "Cheque cobrado")
    expect(page.locator("#cc-cheques-cobrados li", has_text=CH1)).to_have_count(1)
    pend.filter(has_text=CH2).locator("button", has_text="Rechazado").click()
    page.click("#modal-foot button:has-text('Sí, rechazado')")
    ver_toast(page, "Cheque rechazado")
    expect(page.locator("#cc-cheques-rechazados li", has_text=CH2)).to_have_count(1)
    assert saldo(page) == 20000, f"después del rechazo vuelve la deuda: {saldo(page)}"
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    ancho = page.evaluate("document.documentElement.scrollWidth")
    page.screenshot(path="dev/e2e/capturas/v23_celular_cheques.png", full_page=True)
    page.set_viewport_size({"width": 1366, "height": 900})
    assert ancho <= 395, f"el libro de cheques se corre de costado ({ancho}px)"
    return "cheque de tercero cobrado; echeq rechazado → saldo vuelve a $ 20.000; entra en 390px"


@paso("5. Avisos de vencimiento: en Cuentas corrientes y al entrar al panel (vencidas y próximas 7 días)")
def vencimientos(page):
    limpiar(page)
    page.evaluate("async p => _supabase.from('proveedores').update({ plazo_dias: 30 }).eq('slug', p)", PROV)
    hoy = page.evaluate("(() => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 10); })()")
    dias = lambda n: page.evaluate("([h, n]) => { const d = new Date(h + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }", [hoy, n])
    compra(page, PROV, f"{MARCA}-VIEJA", dias(-45), 7000)     # venció hace 15 días
    compra(page, PROV, f"{MARCA}-PRONTO", dias(-27), 3000)    # vence en 3 días
    compra(page, PROV, f"{MARCA}-LEJOS", dias(-1), 9000)      # vence en 29 días: no avisa
    vista(page, "cuentas")
    expect(page.locator("#cc-venc-vencidas li", has_text=f"{MARCA}-VIEJA")).to_contain_text("venció hace 15 días", timeout=8000)
    expect(page.locator("#cc-venc-pronto li", has_text=f"{MARCA}-PRONTO")).to_contain_text("vence en 3 días")
    expect(page.locator("#cc-vencimientos", has_text=f"{MARCA}-LEJOS")).to_have_count(0)
    page.locator("#cc-venc-vencidas li", has_text=f"{MARCA}-VIEJA").locator("button").click()
    expect(page.locator("#cc-detalle h3").first).to_have_text(re.compile(PROV_NOMBRE, re.I), timeout=8000)
    # Al entrar al panel
    page.evaluate("sessionStorage.removeItem('danichap-aviso-venc')")
    page.goto(f"{BASE}/gestion.html")
    page.wait_for_load_state("networkidle")
    aviso = page.locator("#g-aviso-venc")
    expect(aviso).to_be_visible(timeout=8000)
    expect(aviso).to_contain_text("vencida")
    aviso.locator("button", has_text="Ver").click()
    expect(page.locator("#cc-vencimientos")).to_be_visible(timeout=8000)
    expect(page.locator("#g-aviso-venc")).to_have_count(0)
    page.reload()
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(500)
    expect(page.locator("#g-aviso-venc")).to_have_count(0)   # cerrado: no vuelve en la misma sesión
    limpiar(page)
    return "vencida y por vencer listadas; aviso al entrar con botón Ver; no se repite en la sesión"


@paso("10. Cuentas corrientes: tablero de proveedores arriba (deuda, vencido, 7 días, cheques, diferencia, top 5 que abre el detalle) y una sola alerta de vencidos")
def tablero(page):
    limpiar(page)
    page.evaluate("async p => _supabase.from('proveedores').update({ plazo_dias: 30 }).eq('slug', p)", PROV)
    hoy = page.evaluate("(() => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 10); })()")
    dias = lambda n: page.evaluate("([h, n]) => { const d = new Date(h + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }", [hoy, n])
    compra(page, PROV, f"{MARCA}-TV", dias(-45), 7000)     # vencida hace 15 días
    compra(page, PROV, f"{MARCA}-TP", dias(-27), 3000)     # vence en 3 días
    vista(page, "cuentas")
    expect(page.locator("#cc-dash")).to_be_visible(timeout=8000)
    page.wait_for_function("document.querySelector('#cc-dash-top li')", timeout=8000)
    cifras = lambda sel: re.sub(r"\D", "", page.locator(sel).inner_text())
    esperado = page.evaluate("""async () => { const f = (await _supabase.rpc('cc_proveedores', {})).data;
        const venc = f.reduce((s, x) => s + Number(x.vencido_30) + Number(x.vencido_60) + Number(x.vencido_mas), 0);
        return { total: Math.round(f.reduce((s, x) => s + Math.max(0, Number(x.saldo)), 0)), venc: Math.round(venc) }; }""")
    assert cifras("#cc-adeudado") == str(esperado["total"]), (cifras("#cc-adeudado"), esperado)
    assert cifras("#cc-dash-vencido .v") == str(esperado["venc"]) and esperado["venc"] >= 7000, esperado
    assert int(cifras("#cc-dash-7dias .v")) >= 3000
    for i in ("cc-dash-cheques", "cc-dash-dif"):
        expect(page.locator(f"#{i}")).to_be_visible()
    # arriba de los chips y del buscador; la alerta de vencidos es una sola
    ys = page.evaluate("['cc-dash', 'cc-filtros', 'cc-buscar'].map(i => document.getElementById(i).getBoundingClientRect().top)")
    assert ys[0] < ys[1] and ys[0] < ys[2], ys
    expect(page.locator("#cc-vencimientos")).to_have_count(1)
    assert 1 <= page.locator("#cc-dash-top li").count() <= 5
    page.screenshot(path="dev/e2e/capturas/cuentas_dashboard.png", full_page=True)
    page.locator("#cc-dash-top [data-proveedor]").first.click()
    expect(page.locator("#cc-detalle h3").first).to_be_visible(timeout=8000)
    # celular: una columna
    page.set_viewport_size({"width": 390, "height": 844})
    try:
        vista(page, "ventas"); vista(page, "cuentas")
        expect(page.locator("#cc-dash")).to_be_visible(timeout=8000)
        cols = page.evaluate("getComputedStyle(document.querySelector('.cc-dash-grid')).gridTemplateColumns.split(' ').length")
        assert cols == 1 and page.evaluate("document.documentElement.scrollWidth") <= 395, cols
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
    limpiar(page)
    return "totales coinciden con la base; arriba de chips y buscador; top 5 abre el detalle; una columna en 390px"


@paso("6. Cargar resumen (PDF): se lee, se muestra el saldo y se guarda para comparar (función leída simulada)")
def resumen_pdf(page):
    guardado = {}
    lectura = {"datos": {"proveedor_nombre": "Almas", "fecha": "2026-11-30", "saldo": 4000, "advertencias": [], "comprobantes": [
        {"comprobante": "FC A 0009-00000001", "fecha": "2026-11-05", "vence": None, "total": 4000, "saldo": 4000, "condicion": None}]},
        "modelo": "prueba", "lecturas_hoy": 1, "limite_diario": 4}

    def funcion(route):
        cuerpo = json.loads(route.request.post_data or "{}")
        guardado["pedido"] = cuerpo
        route.fulfill(status=200, content_type="application/json", body=json.dumps(lectura))

    def tabla(route):
        if route.request.method == "POST":
            guardado["fila"] = json.loads(route.request.post_data)
            return route.fulfill(status=201, content_type="application/json", body="[]")
        datos = []
        if guardado.get("fila") and f"proveedor=eq.{PROV}" in route.request.url:
            datos = [{**guardado["fila"], "fecha_lectura": "2026-12-02T12:00:00Z"}]
        route.fulfill(status=200, content_type="application/json", body=json.dumps(datos))

    page.route("**/functions/v1/leer-factura", funcion)
    page.route("**/rest/v1/resumenes_proveedor*", tabla)
    try:
        abrir_cuenta(page, PROV, PROV_NOMBRE)
        page.click("#cc-resumen-pdf")
        page.locator("#modal-body input[type=file]").set_input_files({"name": "resumen.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4 resumen de prueba"})
        page.click("#cc-pdf-leer")
        expect(page.locator("#cc-pdf-saldo")).to_contain_text("$ 4.000", timeout=8000)
        assert guardado["pedido"]["tipo"] == "resumen" and guardado["pedido"]["media_type"] == "application/pdf", guardado["pedido"]
        page.click("#cc-pdf-guardar")
        ver_toast(page, "Resumen de Almas guardado")
        f = guardado["fila"]
        assert f["proveedor"] == PROV and f["saldo_segun_proveedor"] == 4000 and f["datos"]["origen"] == "pdf", f
        expect(page.locator("#cc-resumen")).to_contain_text("cargado de un PDF", timeout=8000)
        expect(page.locator("#cc-sc-facturas li", has_text="0009-00000001")).to_be_visible()
        # Una función vieja (sin el modo resumen) devuelve una factura: avisa que hay que actualizarla
        lectura["datos"] = {"tipo_documento": "factura", "renglones": [], "total": 10}
        page.click("#cc-resumen-pdf")
        page.locator("#modal-body input[type=file]").set_input_files({"name": "resumen.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4 x"})
        page.click("#cc-pdf-leer")
        expect(page.locator("#cc-pdf-zona")).to_contain_text("actualizar la función leer-factura", timeout=8000)
        expect(page.locator("#cc-pdf-guardar")).to_be_hidden()
        page.keyboard.press("Escape")
    finally:
        page.unroute("**/functions/v1/leer-factura", funcion)
        page.unroute("**/rest/v1/resumenes_proveedor*", tabla)
    return "lee con tipo 'resumen', guarda saldo $ 4.000 con origen pdf y aparece en 'facturas sin cargar'"


@paso("7. Descuentos por pronto pago (varios por proveedor), elegido al pagar como nota de crédito; pago a cuenta")
def descuento(page):
    limpiar(page)
    rid = compra(page, PROV, f"{MARCA}-DESC", "2026-11-28", 100000)
    abrir_cuenta(page, PROV, PROV_NOMBRE)
    page.click("#cc-descuento")
    page.locator("#modal-body input[aria-label='Condición del descuento']").last.fill("pagando a 7 días")
    page.locator("#modal-body input[aria-label='Descuento en %']").last.fill("5")
    page.click("#cc-desc-agregar")
    page.locator("#modal-body input[aria-label='Condición del descuento']").last.fill("contado")
    page.locator("#modal-body input[aria-label='Descuento en %']").last.fill("2,5")
    page.click("#modal-foot button:has-text('Guardar')")
    ver_toast(page, "descuentos por pronto pago")
    expect(page.locator("#cc-descuento-texto")).to_contain_text("5% · pagando a 7 días / 2,5% · contado", timeout=8000)
    pagar(page, "95.000")
    expect(page.locator("#cc-pago-desc option")).to_have_count(3)
    page.select_option("#cc-pago-desc", label="5% · pagando a 7 días")
    expect(page.locator("#cc-pago-desc-texto")).to_contain_text("nota de crédito de $ 5.000")
    page.click("#modal-foot button:has-text('Guardar pago')")
    ver_toast(page, "descuento de $ 5.000 guardados")
    assert saldo(page) == 0, f"con el descuento queda saldada: {saldo(page)}"
    nota = page.evaluate("async r => (await _supabase.from('notas_proveedor').select('monto, motivo, recepcion_id').eq('recepcion_id', r).eq('anulado', false)).data", rid)
    assert len(nota) == 1 and float(nota[0]["monto"]) == 5000 and "pagando a 7 días" in nota[0]["motivo"], nota
    # Un % inválido no se guarda
    page.click("#cc-descuento")
    page.locator("#modal-body input[aria-label='Descuento en %']").first.fill("150")
    page.click("#modal-foot button:has-text('Guardar')")
    ver_toast(page, "mayor a 0 y menor a 100")
    page.keyboard.press("Escape")
    # Pago a cuenta: con una compra impaga, el pago no se aplica a ella y queda a favor
    rid2 = compra(page, PROV, f"{MARCA}-ACTA", "2026-11-29", 8000)
    abrir_cuenta(page, PROV, PROV_NOMBRE)
    pagar(page, "3.000")
    page.check("#cc-pago-a-cuenta")
    expect(page.locator("#modal-body .cc-reparto")).to_be_hidden()
    expect(page.locator("#modal-body .cc-reparto-res")).to_contain_text("Pago a cuenta")
    page.click("#modal-foot button:has-text('Guardar pago')")
    ver_toast(page, "Pago Nº")
    assert saldo(page) == 5000, f"el pago a cuenta baja el saldo: {saldo(page)}"
    apl = page.evaluate("async r => (await _supabase.from('pagos_aplicaciones').select('id').eq('recepcion_id', r)).data", rid2)
    assert apl == [], f"el pago a cuenta no se aplica a la factura: {apl}"
    return "2 descuentos; pago de $ 95.000 + nota de $ 5.000 (7 días) → saldo 0; pago a cuenta de $ 3.000 sin aplicar → saldo $ 5.000"


@paso("9. Buscador de proveedores en Cuentas corrientes (incluye los que no tienen deuda)")
def buscador(page):
    vista(page, "cuentas")
    expect(page.locator("#cc-buscar")).to_be_visible(timeout=8000)
    page.fill("#cc-buscar", "alm")
    expect(page.locator(f".cc-fila[data-proveedor='{PROV}']").first).to_be_visible()
    visibles = page.locator(".cc-fila:visible")
    assert all("alm" in t.lower() for t in visibles.all_inner_texts()), visibles.all_inner_texts()
    page.fill("#cc-buscar", "zzzz-no-existe")
    expect(page.locator("#cc-buscar-nada")).to_be_visible()
    page.fill("#cc-buscar", "")
    expect(page.locator("#cc-buscar-nada")).to_be_hidden()
    return "filtra al instante; 'alm' muestra Almas aunque no tenga deuda; sin resultados avisa"


@paso("7b. Cuentas corrientes: chips con todos los proveedores (varios a la vez, con y sin deuda)")
def chips_proveedores(page):
    vista(page, "cuentas")
    chips = page.locator("#cc-filtros .filtro[data-chip]")
    expect(page.locator("#cc-filtros")).to_be_visible(timeout=8000)
    page.locator("#cc-lista .cc-fila").first.wait_for(state="attached", timeout=8000)
    # "Todos" + un chip por proveedor (con y sin deuda); se espera a que la lista termine de repintarse
    page.wait_for_function("document.querySelectorAll('#cc-filtros [data-chip]').length === document.querySelectorAll('#cc-lista .cc-fila').length + 1", timeout=8000)
    total = page.locator("#cc-lista .cc-fila").count()
    page.locator(f"#cc-filtros [data-chip='{PROV}']").click()
    expect(page.locator(".cc-fila:visible")).to_have_count(1)
    expect(page.locator(f".cc-fila[data-proveedor='{PROV}']")).to_be_visible()
    otro = page.locator("#cc-filtros .filtro[data-chip]:not([data-chip='todos']):not([data-chip='%s'])" % PROV).first
    otro.click()
    expect(page.locator(".cc-fila:visible")).to_have_count(2)
    page.fill("#cc-buscar", "alm")                       # la búsqueda también filtra los chips visibles
    expect(page.locator(".cc-fila:visible")).to_have_count(1)
    assert page.locator("#cc-filtros [data-chip]:visible").count() == 2   # "Todos" + Almas
    page.fill("#cc-buscar", "")
    page.locator("#cc-filtros [data-chip='todos']").click()
    expect(page.locator(".cc-fila:visible")).to_have_count(total)
    page.set_viewport_size({"width": 390, "height": 844})
    try:
        ov = page.evaluate("(() => { const e = document.getElementById('cc-filtros'); return [getComputedStyle(e).overflowX, document.documentElement.scrollWidth]; })()")
        assert ov[0] == "auto" and ov[1] <= 395, ov   # en el celular la fila se desplaza, la página no
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
    return f"{total} proveedores en chips; elegir uno y dos filtra (incluye sin deuda); búsqueda acota chips; 'Todos' limpia; celular desplaza"


@paso("8. Imprimir el estado de cuenta del proveedor (vista de impresión limpia)")
def imprimir(page):
    page.evaluate("window.__impreso = 0; window.print = () => { window.__impreso++; }")
    page.click("#cc-imprimir")
    page.wait_for_function("window.__impreso === 1", timeout=5000)
    area = page.locator("#print-area")
    texto = area.inner_text() if area.is_visible() else page.evaluate("document.getElementById('print-area').textContent")
    assert f"Estado de cuenta con {PROV_NOMBRE}" in texto and f"{MARCA}-DESC" in texto, texto[:300]
    limpiar(page)
    assert saldo(page) == 0, f"la cuenta de prueba quedó en {saldo(page)}"
    return "estado de cuenta con movimientos listo para imprimir; cuenta de prueba limpia"


@paso("Celular (390px): Recepción con filtros y Cuentas corrientes sin correrse de costado")
def celular(page):
    page.set_viewport_size({"width": 390, "height": 844})
    malas = []
    try:
        for v in ("recepcion", "cuentas"):
            vista(page, v)
            page.wait_for_timeout(400)
            ancho = page.evaluate("document.documentElement.scrollWidth")
            page.screenshot(path=f"dev/e2e/capturas/v23_celular_{v}.png", full_page=True)
            if ancho > 395:
                malas.append(f"{v} ({ancho}px)")
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
    assert not malas, "se corre de costado: " + ", ".join(malas)
    return "entra en 390px"


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: d.dismiss())
        page.on("pageerror", lambda e: errores.append(f"JS: {e}"))
        page.on("console", lambda m: m.type == "error" and not any(x in m.text for x in ("frame-ancestors", "X-Frame")) and errores.append(f"consola: {m.text[:200]}"))
        try:
            for f in (entrar, recepcion_buscar, distrisuper_cuentas, cheques, vencimientos, tablero, resumen_pdf, descuento, imprimir, buscador, chips_proveedores, celular):
                f(page)
        finally:
            try:
                limpiar(page)
            except Exception:  # noqa: BLE001
                pass
        b.close()
    ok = sum(1 for _, bien, _ in resultados if bien)
    print(f"\nPedido 02/12 (v23): {ok}/{len(resultados)} OK\n")
    for n, bien, d in resultados:
        print(f"{'OK   ' if bien else 'FALLA'} {n} — {d}")
    print(f"\nErrores de consola/JS: {len(errores)}")
    for e in errores[:20]:
        print("  " + e)
    sys.exit(0 if ok == len(resultados) and not errores else 1)


if __name__ == "__main__":
    main()
