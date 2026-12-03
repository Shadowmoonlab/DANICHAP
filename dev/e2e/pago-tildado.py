"""Registrar pago eligiendo boletas, con descuento 10+4. Contra el ambiente local (npm run dev), datos FICTICIOS que limpia.
Uso: python dev/e2e/pago-tildado.py
"""
import os, re, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright, expect
import v23 as base

PROV, NOMBRE, BASE = base.PROV, base.PROV_NOMBRE, base.BASE
errores = []


def pagar_abrir(page):
    page.click("#cc-pagar")
    expect(page.locator("#modal-title")).to_contain_text("Pago a")


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page(viewport={"width": 390, "height": 800})   # celular
        page.on("dialog", lambda d: d.dismiss())
        page.on("pageerror", lambda e: errores.append(f"JS: {e}"))
        try:
            page.goto(f"{BASE}/login.html")
            page.evaluate("localStorage.setItem('danichap-dev-usuario', 'admin')")
            page.goto(f"{BASE}/gestion.html")
            page.wait_for_load_state("networkidle")
            expect(page.locator("#g-user")).not_to_be_empty(timeout=8000)
            base.limpiar(page)
            # Arrancar sin descuentos de corridas anteriores (con más de uno el panel muestra un selector, no la casilla)
            page.evaluate("async p => await _supabase.from('proveedores').update({ descuentos: [] }).eq('slug', p)", PROV)
            ids =[base.compra(page, PROV, f"E2E23-T{i}", f"2026-11-2{i}", t) for i, t in enumerate([65000, 35000, 20000])]
            base.abrir_cuenta(page, PROV, NOMBRE)
            # Descuento 10+4 cargado una sola vez en la ficha
            page.click("#cc-descuento")
            page.locator("#modal-body input[aria-label='Condición del descuento']").last.fill("pagando al contado")
            page.locator("#modal-body input[aria-label='Descuento en %']").last.fill("10+4")
            page.click("#modal-foot button:has-text('Guardar')")
            base.ver_toast(page, "descuentos por pronto pago")
            expect(page.locator("#cc-descuento-texto")).to_contain_text("10+4 · pagando al contado", timeout=8000)

            pagar_abrir(page)
            cajas = page.locator("#modal-body .cc-remito input[type=checkbox]")
            assert cajas.count() == 3 and not any(cajas.nth(i).is_checked() for i in range(3)), "las boletas arrancan sin tildar"
            expect(page.locator("#cc-pago-desc")).to_have_value("10+4")   # viene el del proveedor
            # Tocar la fila entera (no solo la casilla): la de 65.000 y la de 35.000
            page.locator("#modal-body .cc-remito", has_text="E2E23-T0").click()
            page.locator("#modal-body .cc-remito", has_text="E2E23-T1").click()
            res = page.locator("#modal-body .cc-resumen-fijo")
            expect(res).to_contain_text("Boletas elegidas: 2 · $ 100.000")
            expect(res).to_contain_text("Descuento 10+4: − $ 13.600")
            expect(res).to_contain_text("PAGÁS: $ 86.400")
            expect(page.locator("#cc-pago-confirmar")).to_have_text(re.compile(r"Confirmar pago de \$\s86\.400"))
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "sin scroll horizontal en el celular"
            expect(page.locator("#cc-pago-confirmar")).to_be_in_viewport()
            # Tildar todas / destildar
            page.click("#cc-tildar-todas")
            expect(res).to_contain_text("Boletas elegidas: 3 · $ 120.000")
            page.click("#cc-tildar-todas")
            expect(res).not_to_contain_text("Boletas elegidas")
            page.locator("#modal-body .cc-remito", has_text="E2E23-T0").click()
            page.locator("#modal-body .cc-remito", has_text="E2E23-T1").click()
            # Sin descuento: el total vuelve a la suma
            page.fill("#cc-pago-desc", "")
            expect(res).to_contain_text("PAGÁS: $ 100.000")
            page.fill("#cc-pago-desc", "10+")   # inválido: no se aplica
            expect(res).to_contain_text("PAGÁS: $ 100.000")
            page.fill("#cc-pago-desc", "10+4")
            expect(res).to_contain_text("PAGÁS: $ 86.400")
            page.locator("#modal-body input[aria-label='Monto del pago']").press("Enter")   # Enter confirma
            base.ver_toast(page, "Listo: se cancelaron 2 boletas")
            assert base.saldo(page) == 20000, f"quedó solo la tercera: {base.saldo(page)}"
            pend = page.evaluate("async ids => { const out = []; for (const i of ids) out.push((await _supabase.rpc('saldo_recepcion', { p_id: i })).data); return out; }", ids)
            assert [float(x) for x in pend] == [0, 0, 20000], pend
            notas = page.evaluate("async ids => (await _supabase.from('notas_proveedor').select('monto, recepcion_id').in('recepcion_id', ids).eq('anulado', false)).data", ids)
            assert sorted(float(n["monto"]) for n in notas) == [4760, 8840], notas
            print("OK  pago tildado 10+4: 2 boletas canceladas, pagó $ 86.400, quedan $ 20.000")
        finally:
            try:
                base.limpiar(page)
            except Exception:  # noqa: BLE001
                pass
            b.close()
    print(f"Errores de JS: {len(errores)}", *errores[:10], sep="\n  ")
    sys.exit(1 if errores else 0)


if __name__ == "__main__":
    main()
