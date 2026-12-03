// distribuidores.mjs — Registro único de robots de precios.
// Sumar un distribuidor = crear scrapers/<archivo>.mjs (usa correrScraper de lib/db.mjs) y agregarlo acá con activo: true.
// El workflow "Precios diarios" arma un trabajo en paralelo por cada distribuidor activo (scrapers/plan.mjs).
// resumen: robot de resumen de cuenta corriente de la misma cuenta (scrapers/<resumen>.mjs): corre en el mismo trabajo,
// después del de precios (nunca dos sesiones de la cuenta a la vez), una vez por día.
// pesado: catálogo grande (más de ~20.000 artículos): corre en la 2ª tanda, cuando terminaron los livianos. Con los 4 grandes
// guardando junto con todos los demás la base del plan gratis no daba abasto (03/12: hasta un conteo daba timeout).
export const DISTRIBUIDORES = [
  { slug: 'dm',                 archivo: 'dm',                 activo: true,  nota: 'API JSON (~32.000)' },
  { slug: 'prautopartes',       archivo: 'pr',                 activo: true, pesado: true,  nota: 'API REST paginada' },
  { slug: 'goicoechea',         archivo: 'goicoechea',         activo: true, pesado: true,  nota: 'API JSON (~70.000), precio con descuento de cliente' },
  { slug: 'distrisuper',        archivo: 'distrisuper',        activo: true, pesado: true,  nota: 'API JSON (~25.000), descuento general y por marca', resumen: 'resumen-distrisuper' },
  { slug: 'otero',              archivo: 'otero',              activo: true,  nota: 'baja lista-excel.php' },
  { slug: 'fal',                archivo: 'fal',                activo: true,  nota: 'lista Excel de Dropbox (~1.600)' },
  { slug: 'delviso',            archivo: 'delviso',            activo: true,  nota: 'planilla de exelconphp.php (formulario EXCEL)' },
  { slug: 'distriferr',         archivo: 'distriferr',         activo: true,  nota: 'portal de clientes: /panel/csv/ si coincide con el panel, si no buscador por rubro y marca (~2.700), neto con descuento del cliente' },
  { slug: 'primeraalternativa', archivo: 'primeraalternativa', activo: true,  nota: 'sitio Django: login con CSRF y lista de /lista/ (Excel/CSV o tabla HTML)' },
  { slug: 'tytsa',              archivo: 'tytsa',              activo: false, nota: 'login con reCAPTCHA: no se automatiza; pedir lista Excel e importarla' },
  { slug: 'plautopartes',       archivo: 'plautopartes',       activo: true,  nota: 'tienda RediRedi pública, sin login: API /inventory/storefront/v2/items (~410)' },
  { slug: 'cromosol',           archivo: 'cromosol',           activo: true, pesado: true,  nota: 'solo http (fetch común, sin navegador): login Spring + /api/products paginada (~187.000 aplicaciones → una fila por código), neto = priceNet', resumen: 'resumen-cromosol' },
  { slug: 'lidercar',           archivo: 'lidercar',           activo: true,  nota: 'app Angular con API JSON: Login/authenticate + Articulos/Buscar paginada (como PR)' },
  { slug: 'rida',               archivo: 'rida',               activo: true,  nota: 'portal Todo Repuestos con API JSON: /api/portal/login + /catalogo (una respuesta, ~270 KB)', resumen: 'resumen-rida' },
];
