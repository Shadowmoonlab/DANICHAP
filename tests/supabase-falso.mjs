// tests/supabase-falso.mjs — API REST de Supabase simulada (solo lo que usan los robots: scraper_runs, el conteo de
// precios_distribuidor y las funciones de guardado), en un servidor HTTP local. Sin red ni base real.
// `fallas` (se puede reemplazar después en .fallas) permite cortar pedidos puntuales: [{ ruta: /regex/, metodo, veces, status, cuerpo }] (status 0 = corte de red).
import http from 'node:http';

const comparar = (fila, clave, filtro) => {
  const i = filtro.indexOf('.');
  const op = filtro.slice(0, i), v = decodeURIComponent(filtro.slice(i + 1));
  const x = fila[clave];
  if (op === 'eq') return String(x) === v;
  if (op === 'is') return v === 'null' ? x == null : v === 'true' ? x === true : x === false;
  if (op === 'lt') return x != null && String(x) < v;
  if (op === 'gte') return x != null && String(x) >= v;
  throw new Error(`filtro sin simular: ${clave}=${filtro}`);
};

export async function supabaseFalso({ activos = {}, fallas = [], runs = [], resumenes = [] } = {}) {
  const pedidos = [];
  let id = runs.reduce((m, r) => Math.max(m, r.id ?? 0), 0);
  const api = { fallas };
  const server = http.createServer(async (req, res) => {
    let cuerpo = '';
    for await (const c of req) cuerpo += c;
    const url = new URL(req.url, 'http://x');
    const ruta = url.pathname.replace('/rest/v1/', '');
    pedidos.push({ metodo: req.method, ruta, query: url.search, cuerpo });

    const falla = api.fallas.find(f => f.veces > 0 && f.ruta.test(ruta + url.search) && (!f.metodo || f.metodo === req.method));
    if (falla) {
      falla.veces--;
      if (!falla.status) { req.socket.destroy(); return; }   // corte de red: fetch rechaza con "fetch failed"
      res.writeHead(falla.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(falla.cuerpo ?? { message: 'falla simulada' }));
      return;
    }
    const json = (o, status = 200, h = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...h }); res.end(o === undefined ? '' : JSON.stringify(o)); };
    const filtros = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit'].includes(k));
    const elegidas = (tabla = runs) => tabla.filter(r => filtros.every(([k, v]) => comparar(r, k, v)));

    if (ruta === 'scraper_runs') {
      if (req.method === 'POST') {
        const fila = { id: ++id, ok: null, fin: null, productos: null, error: null, ...JSON.parse(cuerpo) };
        runs.push(fila);
        if (api.cortarDespuesDeInsertar > 0) { api.cortarDespuesDeInsertar--; req.socket.destroy(); return; }   // se creó pero la respuesta se pierde
        return json(url.searchParams.get('select') ? [{ id: fila.id }] : undefined, 201);
      }
      if (req.method === 'PATCH') {
        const cambiadas = elegidas();
        for (const r of cambiadas) Object.assign(r, JSON.parse(cuerpo));
        return /return=representation/.test(req.headers.prefer ?? '') ? json(cambiadas) : json(undefined, 204);
      }
      let filas = elegidas();
      if (url.searchParams.get('order') === 'inicio.desc') filas = [...filas].sort((a, b) => (a.inicio < b.inicio ? 1 : -1));
      if (url.searchParams.get('limit')) filas = filas.slice(0, Number(url.searchParams.get('limit')));
      return json(filas);
    }
    if (ruta === 'resumenes_proveedor') return json(elegidas(resumenes));
    if (ruta === 'precios_distribuidor') {
      const d = decodeURIComponent(url.searchParams.get('distribuidor')?.slice(3) ?? '');
      return json([], 206, { 'Content-Range': `0-0/${(api.activos ?? activos)[d] ?? 0}` });
    }
    if (ruta === 'rpc/sincronizar_precios') {
      if (api.demoraGuardadoMs) await new Promise(ok => setTimeout(ok, api.demoraGuardadoMs));
      return json(JSON.parse(cuerpo).p_rows.length);
    }
    if (ruta === 'rpc/desactivar_ausentes') return json(0);
    json({ message: `ruta sin simular: ${ruta}` }, 404);
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return Object.assign(api, {
    url: `http://127.0.0.1:${server.address().port}`,
    runs, pedidos,
    cerrar: () => new Promise(ok => { server.closeAllConnections?.(); server.close(ok); }),
  });
}
