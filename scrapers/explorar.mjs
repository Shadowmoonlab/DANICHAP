// explorar.mjs — Robot explorador (se corre UNA vez por sitio, a mano, desde GitHub Actions)
// Entra con las credenciales de los secrets, recorre las páginas internas y guarda en exploracion/<sitio>/
// lo que carga el sitio. Ese material sirve para escribir el scraper definitivo de cada distribuidor.
// Por defecto guarda SOLO la estructura (URLs, métodos, status, títulos y nombres de las claves de los JSON): el
// artifact y los logs de un repo público los puede bajar cualquiera. Con EXPLORAR_COMPLETO=1 guarda además el HTML,
// las capturas y las respuestas enteras (datos de la cuenta de Daniel): usarlo solo en la PC o sabiendo que se publica.
//
// Uso: node scrapers/explorar.mjs <sitio>      (sitios: ver SITIOS)
import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { clavesJson } from './lib/estructura.mjs';

const SITIOS = {
  delviso: {
    inicio: 'https://metalurgicadelviso.com.ar/admgenexel.php',   // acceso de clientes (usuario + pass)
    extras: ['/compras/index.php'],                                // posible resumen de compras (login aparte)
    user: 'DELVISO_USER', pass: 'DELVISO_PASSWORD',
  },
  cromosol: {
    inicio: 'http://slaweb.cromosol.com/login',   // solo responde por http (https se cuelga)
    // Cuenta corriente de cada empresa del grupo (Cromosol, BBA, TYC, Ilegor): la pantalla pide /api/transactions al cargar
    extras: [1, 2, 3, 4].map(n => `/cliente/cuenta-corriente?company=${n}`),
    user: 'CROMOSOL_USER', pass: 'CROMOSOL_PASSWORD',
  },
  otero: {
    inicio: 'https://www.autopartesotero.com.ar/ingresar.php',
    user: 'OTERO_USER', pass: 'OTERO_PASSWORD',
  },
  prautopartes: {
    inicio: 'https://prautopartes.com.ar/',
    extras: ['/cuentascorrientes', '/#/cuentascorrientes'],   // menú "Comprobantes" → /api/CuentasCorrientes
    user: 'PR_USER', pass: 'PR_PASSWORD',
  },
  goicoechea: {
    inicio: 'https://goicoechea.com.ar/',
    extras: ['/cuenta/micuenta'],   // resumen: POST /account/myaccount/filter
    user: 'GOICOECHEA_USER', pass: 'GOICOECHEA_PASSWORD',
  },
  tytsa: {   // Laravel con reCAPTCHA v3: puede bloquear al robot
    inicio: 'https://www.tytsa.com.ar/',
    user: 'TYTSA_USER', pass: 'TYTSA_PASSWORD',
  },
  primeraalternativa: {
    inicio: 'https://www.laprimeraalternativa.com.ar/login/',
    user: 'PRIMERAALT_USER', pass: 'PRIMERAALT_PASSWORD',
  },
  lidercar: {   // Angular (SPA): /login y luego el catálogo de artículos
    inicio: 'https://lidercar.com.ar/login',
    user: 'LIDERCAR_USER', pass: 'LIDERCAR_PASSWORD',
  },
  rida: {   // Todo Repuestos (lista de RIDA): login de clientes en la home
    inicio: 'https://todorepuestosdistr.com/',
    user: 'RIDA_USER', pass: 'RIDA_PASSWORD',
  },
  distrisuper: {   // Next.js; API en /api/auth/login
    inicio: 'https://lupa.distrisuper.com/',
    // El chip de saldo abre el detalle de pagos (otra app); el saldo e impagos vienen de /ctacte/{cliente}
    clicks: ['.tour_1_saldodias'],
    user: 'DISTRISUPER_USER', pass: 'DISTRISUPER_PASSWORD',
  },
  distriferr: {    // la clave viaja en MD5 (campo hpassword)
    inicio: 'https://clientes.distriferr.com.ar/ingreso/',
    user: 'DISTRIFERR_USER', pass: 'DISTRIFERR_PASSWORD',
  },
  dm: {           // DM Distribuidora: el login real es GET /login?cod=&cod2= (lo arma el formulario de la home)
    inicio: 'https://dmcompras.com/',
    user: 'DM_EMAIL', pass: 'DM_PASSWORD',
  },
  fal: {           // WordPress + WooCommerce
    inicio: 'https://autopartesfal.com/mi-cuenta/',
    user: 'FAL_USER', pass: 'FAL_PASSWORD',
  },
};

const MAX_PAGINAS = 25;
const COMPLETO = process.env.EXPLORAR_COMPLETO === '1';
const sitio = process.argv[2];
const cfg = SITIOS[sitio];
if (!cfg) { console.error(`Sitio desconocido. Opciones: ${Object.keys(SITIOS).join(', ')}`); process.exit(1); }

const usuario = process.env[cfg.user] || '';
const clave = process.env[cfg.pass] || '';
const salida = path.join('exploracion', sitio);
await fs.mkdir(salida, { recursive: true });

// Nunca guardar las credenciales en lo que se sube como artifact
// Incluye las formas codificadas en que viajan en formularios y URLs (danichap%40gmail.com, espacios como +)
const variantes = v => [v, encodeURIComponent(v), encodeURIComponent(v).replace(/%20/g, '+'), JSON.stringify(v).slice(1, -1)];
const secretos = [...new Set([usuario, clave].filter(v => v && v.length > 2).flatMap(variantes))]
  .sort((a, b) => b.length - a.length);
// Además, cualquier campo JSON con forma de clave o token (algunos sitios devuelven la clave hasheada)
// Cualquier campo cuyo nombre tenga clave/pass/token/secret (idToken de Firebase en DM, password_temporal, etc.)
const CAMPOS_SECRETOS = /("[\w-]*(?:clave|pass|token|secret)[\w-]*"\s*:\s*)"[^"]*"/gi;
const JWT = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;   // tokens de sesión sueltos (en URLs, HTML o JSON)
const tapar = txt => secretos.reduce((t, v) => t.split(v).join('[OCULTO]'), txt).replace(CAMPOS_SECRETOS, '$1"[OCULTO]"').replace(JWT, '[TOKEN OCULTO]')
  .replace(/https?:\/\/(www\.)?dropbox\.com\/[^"'\s<>]+/gi, '[LINK DROPBOX OCULTO]');   // la lista de Fal da precios sin login
// Solo estructura: de la URL quedan el camino y los NOMBRES de los parámetros (sin sus valores: nº de cliente, búsquedas)
const ruta = u => {
  if (COMPLETO) return tapar(u);
  try { const x = new URL(u); return tapar(x.origin + x.pathname + (x.search ? `?${[...x.searchParams.keys()].join('&')}` : '')); }
  catch { return '[URL]'; }
};

// Cromosol solo anda por http: el Chrome nuevo bloquea esas páginas (net::ERR_BLOCKED_BY_CLIENT) si no se apaga el "solo HTTPS"
const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox',
  '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,HttpsFirstModeV2ForEngagedSites,HttpsFirstModeIncognito'] });
const page = await browser.newPage();
await page.setViewport({ width: 1366, height: 900 });

let nJson = 0;
const indice = [];
const resumen = { sitio, inicio: cfg.inicio, login: 'no intentado', paginas: 0, modo: COMPLETO ? 'completo' : 'solo estructura', vistas: [] };
async function guardarRespuesta(res) {
  const tipo = res.headers()['content-type'] || '';
  const tipoReq = res.request().resourceType();
  if (!['xhr', 'fetch', 'document'].includes(tipoReq)) return;
  if (!tipo.includes('json') && tipoReq === 'document') return;
  try {
    const cuerpo = await res.text();
    if (!cuerpo || cuerpo.length < 2) return;
    if (!COMPLETO) {
      indice.push({ metodo: res.request().method(), url: ruta(res.url()), status: res.status(), bytes: cuerpo.length,
                    claves: clavesJson(cuerpo)?.map(tapar) ?? null });
      return;
    }
    const archivo = `json-${String(++nJson).padStart(3, '0')}.txt`;
    await fs.writeFile(path.join(salida, archivo), tapar(cuerpo.slice(0, 2_000_000)));
    indice.push({ archivo, metodo: res.request().method(), url: tapar(res.url()), status: res.status(),
                  postData: tapar(res.request().postData() || '').slice(0, 500), bytes: cuerpo.length });
  } catch { /* respuestas sin cuerpo (redirects) */ }
}
page.on('response', guardarRespuesta);

async function guardarPagina(nombre) {
  resumen.vistas.push({ nombre, url: ruta(page.url()), titulo: tapar(await page.title().catch(() => '')) });
  if (!COMPLETO) return;
  const html = await page.content();
  await fs.writeFile(path.join(salida, `${nombre}.html`), tapar(html));
  await page.screenshot({ path: path.join(salida, `${nombre}.png`), fullPage: false });
}

async function login() {
  await page.goto(cfg.inicio, { waitUntil: 'networkidle2', timeout: 60_000 });
  await guardarPagina('00-inicio');

  // Algunos sitios tienen el formulario duplicado y oculto (versión móvil): usar el visible
  const passVisible = () => page.evaluateHandle(() =>
    [...document.querySelectorAll('input[type=password]')].find(i => i.offsetParent !== null) || null);

  // SPA / modal: si no hay contraseña a la vista, tocar el botón de ingreso
  for (const texto of ['Login', 'Ingresar', 'Iniciar sesión', 'Iniciar Sesión', 'Acceder', 'Mi cuenta', 'Clientes']) {
    if ((await passVisible()).asElement()) break;
    const boton = await page.$(`::-p-text(${texto})`);
    if (boton) {
      await boton.click().catch(() => {});
      await new Promise(ok => setTimeout(ok, 1500));
    }
  }

  const pass = (await passVisible()).asElement();
  if (!pass) { console.log('No encontré campo de contraseña en la página de inicio'); resumen.login = 'sin formulario'; return; }

  // Campo de usuario: el input de texto/email visible más cercano antes del password
  const user = await page.evaluateHandle(p => {
    const inputs = [...(p.form || document).querySelectorAll('input[type=text],input[type=email],input:not([type])')]
      .filter(i => i.offsetParent !== null);
    return inputs.filter(i => i.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING).pop() || null;
  }, pass);
  if (usuario && user.asElement()) await user.asElement().type(usuario, { delay: 30 });
  await pass.type(clave, { delay: 30 });

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30_000 }).catch(() => {}),
    pass.press('Enter'),
  ]);
  await new Promise(ok => setTimeout(ok, 3000));

  // Formularios que se envían por JavaScript (onsubmit="return false"): apretar el botón
  if ((await passVisible()).asElement()) {
    const enviar = await page.evaluateHandle(() => {
      const visibles = [...document.querySelectorAll('button, input[type=submit], a')].filter(b => b.offsetParent !== null);
      return visibles.find(b => b.type === 'submit') ||
             visibles.find(b => /ingresar|entrar|iniciar|acceder|login/i.test(b.textContent || b.value || '')) || null;
    });
    if (enviar.asElement()) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30_000 }).catch(() => {}),
        enviar.asElement().click().catch(() => {}),
      ]);
      await new Promise(ok => setTimeout(ok, 3000));
    }
  }
  resumen.login = (await passVisible()).asElement() ? 'probablemente falló (sigue el formulario)' : 'ok';
  resumen.url_despues_login = ruta(page.url());
  await guardarPagina('01-despues-login');
}

async function recorrer() {
  const origen = new URL(page.url()).origin;
  const vistos = new Set([page.url()]);
  const cola = await enlaces(origen);
  let n = 2;
  while (cola.length && n < MAX_PAGINAS + 2) {
    const url = cola.shift();
    if (vistos.has(url)) continue;
    vistos.add(url);
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 45_000 });
      await guardarPagina(String(n++).padStart(2, '0') + '-' + new URL(url).pathname.replace(/[^a-z0-9]+/gi, '_').slice(0, 40));
      resumen.paginas++;
      for (const u of await enlaces(origen)) if (!vistos.has(u)) cola.push(u);
    } catch (e) { console.log(`No pude abrir ${ruta(url)}: ${e.message}`); }
  }
}

async function enlaces(origen) {
  const hrefs = await page.$$eval('a[href]', as => as.map(a => a.href));
  return [...new Set(hrefs)]
    .filter(h => h.startsWith(origen) && !/logout|salir|cerrar|\.pdf$|\.jpg$|\.png$|mailto:|whatsapp/i.test(h))
    .map(h => h.split('#')[0]);
}

// Pantallas de resumen de cuenta: se visitan primero (antes del recorrido de 25 páginas) y se espera a que la
// página termine de pedir sus datos, porque muchas los piden un rato después de cargar (Cromosol, PR).
const esperarDatos = () => page.waitForNetworkIdle({ idleTime: 3000, timeout: 25_000 }).catch(() => {});
async function visitarExtras() {
  const origen = new URL(cfg.inicio).origin;
  let n = 0;
  for (const ruta of cfg.extras ?? []) {
    try {
      await page.goto(new URL(ruta, origen).href, { waitUntil: 'networkidle2', timeout: 45_000 });
      await esperarDatos();
      await guardarPagina(`R${++n}-${ruta.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}`);
      resumen.paginas++;
    } catch (e) { console.log(`No pude abrir ${ruta}: ${e.message}`); }
  }
  for (const selector of cfg.clicks ?? []) {
    try {
      await page.goto(page.url(), { waitUntil: 'networkidle2', timeout: 45_000 });
      const el = await page.waitForSelector(selector, { timeout: 15_000 });
      await el.click();
      await esperarDatos();
      await new Promise(ok => setTimeout(ok, 3000));
      await guardarPagina(`C${++n}-${selector.replace(/[^a-z0-9]+/gi, '_').slice(0, 30)}`);
      // Si abrió otra pestaña (ej. la app de pagos de Lupa), también se guarda
      const pestanas = await browser.pages();
      const nueva = pestanas[pestanas.length - 1];
      if (nueva !== page) {
        await nueva.waitForNetworkIdle({ idleTime: 3000, timeout: 25_000 }).catch(() => {});
        if (COMPLETO) await fs.writeFile(path.join(salida, `C${n}-pestana.html`), tapar(await nueva.content()));
        else resumen.vistas.push({ nombre: `C${n}-pestana`, url: ruta(nueva.url()), titulo: tapar(await nueva.title().catch(() => '')) });
        resumen.paginas++;
      }
    } catch (e) { console.log(`No pude tocar ${selector}: ${e.message}`); }
  }
}

// Las pestañas nuevas que abra el sitio también guardan sus respuestas de datos
browser.on('targetcreated', async t => {
  const p = await t.page().catch(() => null);
  if (p && p !== page) p.on('response', guardarRespuesta);
});

try {
  await login();
  await visitarExtras();
  await recorrer();
} finally {
  await fs.writeFile(path.join(salida, 'indice.json'), JSON.stringify(indice, null, 2));
  await fs.writeFile(path.join(salida, 'resumen.json'), JSON.stringify({ ...resumen, respuestas_json: indice.length }, null, 2));
  await browser.close();
  console.log(`Listo (${resumen.modo}): ${indice.length} respuestas JSON anotadas en ${salida}`);
}
