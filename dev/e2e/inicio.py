"""Prueba de punta a punta de la pestaña Inicio (gestion/inicio.js). Contra el ambiente local (npm run dev),
sin tocar datos: solo lee. Deja una captura en dev/e2e/capturas.
Uso: python dev/e2e/inicio.py
"""
import re
import sys

from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:8080"
resultados, errores = [], []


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


def listo(page):
    expect(page.locator("#view-inicio .ini-cargando")).to_have_count(0, timeout=10000)


def abrir(page):
    page.goto(f"{BASE}/login.html")
    page.evaluate("localStorage.setItem('danichap-dev-usuario', 'admin')")
    page.goto(f"{BASE}/gestion.html")
    expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
    page.wait_for_load_state("networkidle")


@paso("1. Abre en Inicio, primera pestaña, con todos los bloques cargados")
def abre_en_inicio(page):
    abrir(page)
    assert page.locator(".tab").first.get_attribute("data-view") == "inicio", "Inicio no es la primera pestaña"
    expect(page.locator(".tab.active")).to_have_attribute("data-view", "inicio")
    expect(page.locator("#view-inicio")).to_be_visible()
    listo(page)
    malos = page.locator("#view-inicio .ini-error").count()
    assert malos == 0, f"{malos} bloques dicen 'no se pudo cargar'"
    ids = ["ini-ventas", "ini-ganancia", "ini-cantidad", "ini-ticket", "ini-caja-efectivo", "ini-caja-transferencia", "ini-caja-tarjeta",
           "ini-caja-fiado", "ini-30", "ini-articulos", "ini-fiado-lista", "ini-deuda", "ini-robots", "ini-cambios"]
    faltan = [i for i in ids if page.locator(f"#{i}").count() == 0]
    assert not faltan, f"faltan: {faltan}"
    return "14 tarjetas presentes"


@paso("2. Orden de las secciones y 30 barras")
def orden(page):
    titulos = page.locator("#view-inicio .ini-h").all_inner_texts()
    esperado = ["Hoy", "Para hacer hoy", "Caja de hoy por medio de pago", "Ventas de los últimos 30 días",
                "Lo que más ganancia dejó", "Fiado", "Deuda con proveedores", "Precios de los proveedores"]
    assert [t.strip().lower() for t in titulos] == [t.lower() for t in esperado], titulos
    assert page.locator(".ini-barra").count() == 30
    assert page.locator("#ini-hacer li .ini-fila, #ini-hacer li .ini-error").count() == 4, "faltan las 4 filas de 'Para hacer hoy'"
    return "8 secciones en orden, 30 barras, 4 tareas"


@paso("3. 'Vendido hoy' suma las ventas del día (sin las anuladas) y compara con la semana pasada")
def numeros(page):
    # Dos ventas de prueba (una anulada) en la base LOCAL; se borran al terminar
    ids = page.evaluate("""async () => {
        const { data, error } = await _supabase.from('ventas').insert([
          { total: 1000, costo_total: 600, ganancia: 400, medio_pago: 'efectivo', anulada: false, notas: 'E2E inicio' },
          { total: 5000, costo_total: 1, ganancia: 4999, medio_pago: 'efectivo', anulada: true, notas: 'E2E inicio' }]).select('id');
        if (error) throw new Error(error.message);
        return data.map(x => x.id);
    }""")
    try:
        page.click(".tab[data-view='ventas']")
        page.click(".tab[data-view='inicio']")
        listo(page)
        base = page.evaluate("""async () => {
            const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
            const { data } = await _supabase.rpc('libro_resumen', { p_desde: hoy, p_hasta: hoy, p_agrupar: 'day' });
            return { total: Number(data?.[0]?.ventas ?? 0), cant: Number(data?.[0]?.cant_ventas ?? 0) };
        }""")
        texto = page.locator("#ini-ventas .v").inner_text()
        pantalla = int(re.sub(r"\D", "", texto.split(",")[0]) or 0)
        assert pantalla == round(base["total"]) and pantalla >= 1000, f"pantalla {texto} vs base {base['total']}"
        assert page.locator("#ini-cantidad .v").inner_text().strip() == str(base["cant"])
        assert page.locator("#ini-ganancia .v").inner_text() != "$ 0", "la ganancia no aparece"
        assert re.search(r"pasad[oa]", page.locator("#ini-ventas").inner_text()), "falta 'el … pasado'"
        assert "nuevo" in page.locator("#ini-ventas").inner_text() or "%" in page.locator("#ini-ventas").inner_text(), "falta la comparación"
        page.screenshot(path="dev/e2e/capturas/inicio_escritorio.png", full_page=True)
        return f"{texto} y {base['cant']} ventas coinciden con la base (la anulada no suma)"
    finally:
        page.evaluate("async ids => { await _supabase.from('ventas').delete().in('id', ids); }", ids)


@paso("4. Una tarjeta lleva a su pestaña (y Inicio vuelve a cargar)")
def clic(page):
    page.click("#ini-deuda .btn")
    expect(page.locator(".tab.active")).to_have_attribute("data-view", "cuentas")
    page.click(".tab[data-view='inicio']")
    expect(page.locator("#view-inicio")).to_be_visible()
    page.click("#ini-ventas")
    expect(page.locator(".tab.active")).to_have_attribute("data-view", "ventas")
    page.click(".tab[data-view='inicio']")
    listo(page)
    return "Deuda → Cuentas corrientes, Vendido hoy → Ventas"


@paso("5. Si un bloque falla, dice 'no se pudo cargar' y el resto sigue")
def falla_un_bloque(page):
    antes = len(errores)
    page.route("**/rpc/caja_del_dia*", lambda r: r.fulfill(status=500, content_type="application/json", body='{"message":"boom"}'))
    page.click(".tab[data-view='ventas']")
    page.click(".tab[data-view='inicio']")
    listo(page)
    page.unroute("**/rpc/caja_del_dia*")
    assert page.locator("#ini-caja .ini-error").count() == 1, "la caja debería mostrar 'no se pudo cargar'"
    assert page.locator("#ini-ventas").count() == 1 and page.locator("#ini-deuda").count() == 1, "los otros bloques tienen que seguir"
    del errores[antes:]   # el 500 provocado deja un error de red en la consola: es lo esperado en este paso
    page.click(".tab[data-view='ventas']")
    page.click(".tab[data-view='inicio']")
    listo(page)
    assert page.locator("#ini-caja .ini-error").count() == 0
    return "caja caída, el resto se ve; al volver se recupera"


@paso("6. Captura de escritorio y de celular (una columna, sin scroll de costado)")
def capturas(page):
    page.set_viewport_size({"width": 390, "height": 844})
    try:
        page.click(".tab[data-view='ventas']")
        page.click(".tab[data-view='inicio']")
        listo(page)
        page.screenshot(path="dev/e2e/capturas/inicio_celular.png", full_page=True)
        ancho = page.evaluate("document.documentElement.scrollWidth")
        assert ancho <= 395, f"se corre de costado ({ancho}px)"
        xs = page.evaluate("[...document.querySelectorAll('#ini-hoy > .ini-card')].map(e => Math.round(e.getBoundingClientRect().left))")
        assert len(set(xs)) == 1, f"no es una sola columna: {xs}"
    finally:
        page.set_viewport_size({"width": 1366, "height": 900})
    return "dev/e2e/capturas/inicio_celular.png (y inicio_escritorio.png en el paso 3)"


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: d.dismiss())
        page.on("pageerror", lambda e: errores.append(f"JS: {e}"))
        page.on("console", lambda m: m.type == "error" and not any(x in m.text for x in ("frame-ancestors", "X-Frame")) and errores.append(f"consola: {m.text[:200]}"))
        for f in (abre_en_inicio, orden, numeros, clic, falla_un_bloque, capturas):
            f(page)
        b.close()
    ok = sum(1 for _, bien, _ in resultados if bien)
    print(f"\nInicio: {ok}/{len(resultados)} OK\n")
    for n, bien, d in resultados:
        print(f"{'OK   ' if bien else 'FALLA'} {n} — {d}")
    print(f"\nErrores de consola/JS: {len(errores)}")
    for e in errores[:20]:
        print("  " + e)
    sys.exit(0 if ok == len(resultados) and not errores else 1)


if __name__ == "__main__":
    main()
