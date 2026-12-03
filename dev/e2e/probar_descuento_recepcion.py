"""Recepción: columna Desc. % — 78.400 con 20% → 62.720, cambiar el % no acumula, % inválido en rojo, celular 390px."""
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 390, "height": 800})
    page.goto("http://localhost:8080/login.html")
    page.evaluate("localStorage.setItem('danichap-dev-usuario', 'admin')")
    page.goto("http://localhost:8080/gestion.html")
    page.wait_for_load_state("networkidle")
    page.click(".tab[data-view='recepcion']")
    page.click("button:has-text('Cargar factura o remito')")
    page.click("button:has-text('Cargar a mano')")
    costo = page.locator(".tbl-recep input[aria-label='Costo unitario']").first
    desc = page.locator(".tbl-recep input[aria-label='Descuento %']").first
    def leer(): return costo.input_value()
    costo.fill("78.400"); costo.press("Tab")
    page.wait_for_timeout(200)
    desc.fill("20"); desc.press("Tab"); page.wait_for_timeout(200)
    assert leer() == "62720", leer()
    desc.fill("10"); desc.press("Tab"); page.wait_for_timeout(200)
    assert leer() == "70560", leer()          # no acumula
    desc.fill("150"); desc.press("Tab"); page.wait_for_timeout(200)
    assert leer() == "78400" and "input-mal" in desc.get_attribute("class")
    desc.fill("20"); desc.press("Tab"); page.wait_for_timeout(200)
    costo.fill("50.000"); costo.press("Tab"); page.wait_for_timeout(200)
    assert leer() == "40000", leer()          # lo tipeado es la nueva base
    ancho = page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    visible = desc.is_visible()
    print("OK e2e: 78.400-20%=62.720, sin acumular, invalido en rojo, base nueva=40.000; scroll_pagina_ok=", ancho, "desc_visible=", visible)
    b.close()
