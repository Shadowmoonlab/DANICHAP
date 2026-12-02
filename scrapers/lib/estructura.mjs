// estructura.mjs — Lo que el explorador (scrapers/explorar.mjs) publica por defecto: la forma de los datos, sin los datos.

const MAX_CLAVES = 300;

/**
 * Nombres de las claves de un JSON, como rutas ("data[].saldo"), ordenados y sin repetir; nunca los valores.
 * Las claves que no son un nombre de campo simple (letras y _: los mapas por código, cliente o mail) quedan como "*".
 * Pasado el tope se corta y se avisa con una última clave "… (cortado en N claves)". Si no es JSON → null.
 */
export function clavesJson(texto) {
  let datos;
  try { datos = JSON.parse(texto); } catch { return null; }
  const claves = new Set();
  let cortado = false;
  const recorrer = (v, ruta) => {
    if (claves.size >= MAX_CLAVES) { cortado = true; return; }
    if (Array.isArray(v)) { for (const x of v) recorrer(x, `${ruta}[]`); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      const nombre = /^[A-Za-z_][A-Za-z_-]*$/.test(k) ? k : '*';
      const r = ruta ? `${ruta}.${nombre}` : nombre;
      claves.add(r);
      recorrer(x, r);
    }
  };
  recorrer(datos, '');
  return [...[...claves].sort(), ...(cortado ? [`… (cortado en ${MAX_CLAVES} claves)`] : [])];
}
