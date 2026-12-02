// supabase.js — Cliente Supabase singleton + helpers

// Ambiente de pruebas LOCAL (npm run dev): dev/server.mjs inyecta window.__DANICHAP_DEV__.
// En producción no existe y todo apunta a Supabase real.
const DEV = window.__DANICHAP_DEV__ || null;
const DEV_KEY = 'danichap-dev-usuario';

const SUPABASE_URL     = DEV ? DEV.url : 'https://stambpkmtwtnhfjmxztl.supabase.co';
const SUPABASE_ANON_KEY = DEV ? DEV.anonKey : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN0YW1icGttdHd0bmhmam14enRsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQ5MjM5NjksImV4cCI6MjA5MDQ5OTk2OX0.f-0w0-NoJksWXPr5LCrH8uDbUvVR7LicVxEAixoMkZ8';

const { createClient } = supabase;
const _devUsuario = () => DEV?.users[localStorage.getItem(DEV_KEY)] || null;
const _supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, DEV
  ? { accessToken: async () => _devUsuario()?.token || DEV.anonKey }
  : {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    }
  });

/* ── Auth (local: login simulado con los usuarios de dev/seed.sql) ───────── */
const _devListeners = [];
const DevAuth = {
  _user() { const u = _devUsuario(); return u ? { id: u.id, email: u.email } : null; },
  async getUser() { return this._user(); },
  async getSession() { const u = _devUsuario(); return u ? { user: this._user(), access_token: u.token } : null; },
  async signIn(email, password) {
    const [clave] = Object.entries(DEV.users).find(([, u]) => u.email === String(email).trim().toLowerCase()) || [];
    if (!clave || password !== DEV.password) {
      return { data: { user: null }, error: { message: 'Invalid login credentials' } };
    }
    localStorage.setItem(DEV_KEY, clave);
    const session = await this.getSession();
    _devListeners.forEach(cb => cb('SIGNED_IN', session));
    return { data: { user: session.user, session }, error: null };
  },
  async signUp() {
    return { data: { user: null }, error: { message: 'En el ambiente local usá admin@danichap.test o cliente@danichap.test' } };
  },
  // Recuperación de contraseña simulada: login.html#type=recovery muestra el formulario de clave nueva
  async recuperarClave() { return { error: null }; },
  async sesionDeRecuperacion() { return /type=recovery/.test(location.hash); },
  async cambiarClave() { return { error: null }; },
  async signOut() {
    localStorage.removeItem(DEV_KEY);
    _devListeners.forEach(cb => cb('SIGNED_OUT', null));
    return { error: null };
  },
  onAuthChange(cb) {
    _devListeners.push(cb);
    return { data: { subscription: { unsubscribe() { _devListeners.splice(_devListeners.indexOf(cb), 1); } } } };
  },
};

const Auth = DEV ? DevAuth : {
  async getUser() {
    // getSession() lee localStorage — instantáneo, sin roundtrip al servidor
    // getUser() valida el JWT contra el servidor — puede tardar o fallar offline
    // Usamos getSession para detección rápida de sesión activa
    const { data } = await _supabase.auth.getSession();
    return data?.session?.user ?? null;
  },
  async getSession() {
    const { data } = await _supabase.auth.getSession();
    return data?.session ?? null;
  },
  async signIn(email, password) {
    return _supabase.auth.signInWithPassword({ email, password });
  },
  async signUp(email, password, nombre) {
    return _supabase.auth.signUp({
      email, password,
      options: { data: { nombre } },
    });
  },
  async signOut() { return _supabase.auth.signOut(); },
  onAuthChange(cb) { return _supabase.auth.onAuthStateChange(cb); },

  // ── Olvidé mi contraseña ──
  // Supabase manda un mail con un link a login.html#access_token=…&refresh_token=…&type=recovery
  async recuperarClave(email) {
    return _supabase.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/login.html` });
  },
  // detectSessionInUrl está apagado: el link de recuperación se toma acá, solo en login.html
  async sesionDeRecuperacion() {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get('type') !== 'recovery' || !p.get('access_token') || !p.get('refresh_token')) return false;
    history.replaceState(null, '', location.pathname);   // que el token no quede en la barra ni en el historial
    const { error } = await _supabase.auth.setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token') });
    return !error;
  },
  async cambiarClave(password) { return _supabase.auth.updateUser({ password }); },
};

/* ── Perfiles ─────────────────────────────────────────────────────────────── */
const Perfiles = {
  async get(userId) {
    const { data, error } = await _supabase
      .from('perfiles').select('*').eq('id', userId).single();
    if (error) console.warn('Perfiles.get error:', error.message, '| userId:', userId);
    return data;
  },
  async isAdmin(userId) {
    const p = await Perfiles.get(userId);
    return p?.rol === 'admin';
  },
};

/* ── Productos ────────────────────────────────────────────────────────────── */
const Productos = {
  async list(filtros = {}) {
    // De a 1000 (lo máximo que devuelve la base por pedido): con más productos, los más viejos no aparecían
    const data = [];
    for (let desde = 0; ; desde += 1000) {
      let q = _supabase.from('productos').select('*').eq('stock', true);
      if (filtros.categoria)  q = q.eq('categoria', filtros.categoria);
      if (filtros.destacado)  q = q.eq('destacado', true);
      if (filtros.busqueda)   q = q.ilike('nombre', `%${filtros.busqueda}%`);
      const r = await q.order('created_at', { ascending: false }).order('id').range(desde, desde + 999);
      if (r.error) return { data: [], error: r.error };   // vacío: el catálogo usa su respaldo en vez de mostrar una parte
      data.push(...r.data);
      if (r.data.length < 1000) return { data, error: null };
    }
  },
  // Admin-only: all products regardless of stock
  async listAll() {
    const { data, error } = await _supabase
      .from('productos').select('*').order('created_at', { ascending: false });
    return { data: data || [], error };
  },
  async get(id) {
    const { data } = await _supabase
      .from('productos').select('*').eq('id', id).single();
    return data;
  },
  async create(prod) {
    return _supabase.from('productos').insert(prod).select().single();
  },
  async update(id, updates) {
    return _supabase.from('productos')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id).select().single();
  },
  async delete(id) {
    return _supabase.from('productos').delete().eq('id', id);
  },
  async uploadImagen(file) {
    // Always use .jpg for watermarked files (applyWatermark outputs JPEG)
    const ext  = file.type === 'image/jpeg' ? 'jpg'
               : file.type === 'image/png'  ? 'png'
               : (file.name.split('.').pop() || 'jpg');
    const path = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error } = await _supabase.storage
      .from('productos').upload(path, file, {
        upsert: false,
        contentType: file.type || 'image/jpeg',
      });
    if (error) return { url: null, error };
    const { data } = _supabase.storage.from('productos').getPublicUrl(path);
    return { url: data.publicUrl, error: null };
  },

  // Subir múltiples imágenes, retorna array de URLs
  async uploadImagenes(files) {
    const results = [];
    for (const file of files) {
      const { url, error } = await Productos.uploadImagen(file);
      if (!error && url) results.push(url);
    }
    return results;
  },
};

/* ── Carrito DB ───────────────────────────────────────────────────────────── */
const CarritoDB = {
  async get(userId) {
    const { data } = await _supabase
      .from('carrito')
      .select('*, productos(*)')
      .eq('user_id', userId);
    return data || [];
  },
  async add(userId, productoId, cantidad = 1) {
    // Upsert: si ya existe, sumar cantidad
    const { data: existing } = await _supabase
      .from('carrito')
      .select('cantidad')
      .eq('user_id', userId)
      .eq('producto_id', productoId)
      .single();

    if (existing) {
      return _supabase.from('carrito')
        .update({ cantidad: existing.cantidad + 1 })
        .eq('user_id', userId)
        .eq('producto_id', productoId);
    }
    return _supabase.from('carrito')
      .insert({ user_id: userId, producto_id: productoId, cantidad });
  },
  async updateCantidad(userId, productoId, cantidad) {
    if (cantidad <= 0) return CarritoDB.remove(userId, productoId);
    return _supabase.from('carrito')
      .update({ cantidad })
      .eq('user_id', userId)
      .eq('producto_id', productoId);
  },
  async remove(userId, productoId) {
    return _supabase.from('carrito')
      .delete()
      .eq('user_id', userId)
      .eq('producto_id', productoId);
  },
  async clear(userId) {
    return _supabase.from('carrito').delete().eq('user_id', userId);
  },
};
