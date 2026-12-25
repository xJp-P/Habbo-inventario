// backend/db/clienteLocal.js — un "Supabase de bolsillo" sobre PGlite, para pruebas y
// para el modo demo (`npm run demo`).
//
// POR QUE EXISTE: la app real habla con Supabase (Postgres en la nube). Para probar el
// esquema, la seguridad por filas y las funciones SQL sin depender de internet ni de
// Docker, aca se levanta PGlite (Postgres 18 compilado a WebAssembly, dentro de Node),
// se le instala EXACTAMENTE el mismo archivo supabase/migrations/*.sql y se expone la
// PARTE de la API de supabase-js que usa la app:
//
//   from(tabla).select/insert/update/upsert/delete + eq/neq/in/is/order/range/limit
//   + single/maybeSingle · rpc(funcion, args) · auth.signInWithPassword/signOut/
//   getSession/getUser/onAuthStateChange · channel(...).on('postgres_changes').subscribe
//
// Cada consulta corre en una transaccion con `SET LOCAL ROLE authenticated` (o anon) y
// el id del usuario en `request.jwt.claim.sub`, que es lo que lee auth.uid(): las
// politicas RLS se aplican igual que en Supabase. El "tiempo real" se simula con un
// trigger que hace NOTIFY en cada insert/update de `compras` y de `eventos_sniper`, y en
// `inventario_habbo` solo si esta en la publicacion supabase_realtime (migracion
// 20261011000000), como en Supabase.
//
// NO es un reemplazo de Supabase en produccion: no hay red, ni PostgREST, ni JWT.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR_MIGRACIONES = path.join(__dirname, '..', '..', 'supabase', 'migrations');
const CANAL_NOTIFY = 'habbo_realtime_local';
const IDENT = /^[a-z_][a-z0-9_]*$/;

// Lo minimo de Supabase que el esquema da por hecho: esquema auth, auth.uid() y roles.
const SQL_BASE = `
  create schema if not exists auth;
  create table if not exists auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique not null,
    clave_hash text not null
  );
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  end $$;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  -- La publicacion de Realtime que trae todo proyecto de Supabase (vacia).
  do $$ begin
    if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if;
  end $$;
`;

// "Tiempo real" local: NOTIFY con la fila nueva, que el cliente reparte a los canales.
const SQL_TIEMPO_REAL = `
  create or replace function public._local_notificar() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
    perform pg_notify('${CANAL_NOTIFY}', json_build_object(
      'table', tg_table_name, 'eventType', tg_op, 'new', row_to_json(new))::text);
    return new;
  end $$;
  -- La foto del inventario: solo el keko y la hora. Realtime deja fuera los campos grandes
  -- (la lista de furnis), y NOTIFY no admite mas de 8000 bytes.
  create or replace function public._local_notificar_inventario() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
    perform pg_notify('${CANAL_NOTIFY}', json_build_object(
      'table', tg_table_name, 'eventType', tg_op, 'new', json_build_object(
        'propietario', new.propietario, 'keko', new.keko, 'recibido_en', new.recibido_en))::text);
    return new;
  end $$;
  do $$ begin
    -- Una base sin migraciones (el proyecto recien creado del asistente) no tiene tablas.
    if to_regclass('public.compras') is not null then
      drop trigger if exists compras_tiempo_real_local on public.compras;
      create trigger compras_tiempo_real_local after insert or update on public.compras
        for each row execute function public._local_notificar();
    end if;
    if to_regclass('public.eventos_sniper') is not null then
      drop trigger if exists eventos_tiempo_real_local on public.eventos_sniper;
      create trigger eventos_tiempo_real_local after insert on public.eventos_sniper
        for each row execute function public._local_notificar();
    end if;
    if exists (select 1 from pg_publication_tables
                where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'inventario_habbo') then
      drop trigger if exists inventario_tiempo_real_local on public.inventario_habbo;
      create trigger inventario_tiempo_real_local after insert or update on public.inventario_habbo
        for each row execute function public._local_notificar_inventario();
    end if;
    -- La del Mercadillo (migracion 20261021000000), igual: solo el keko y la hora.
    if exists (select 1 from pg_publication_tables
                where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mercadillo_habbo') then
      drop trigger if exists mercadillo_tiempo_real_local on public.mercadillo_habbo;
      create trigger mercadillo_tiempo_real_local after insert or update on public.mercadillo_habbo
        for each row execute function public._local_notificar_inventario();
    end if;
  end $$;
`;

function hashClave(clave, sal = crypto.randomBytes(16).toString('hex')) {
  return sal + ':' + crypto.scryptSync(String(clave), sal, 32).toString('hex');
}

function claveValida(clave, guardado) {
  const [sal, hash] = String(guardado).split(':');
  const calc = crypto.scryptSync(String(clave), sal, 32);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}

function ident(nombre) {
  if (!IDENT.test(nombre)) throw new Error(`Identificador no permitido: ${nombre}`);
  return nombre;
}

function aError(e) {
  return { code: e.code || 'LOCAL', message: e.message, details: e.detail || null, hint: e.hint || null };
}

// Valor de un argumento de rpc: objetos y listas de objetos van como jsonb; listas de
// numeros, como arreglo de Postgres ({1,2,3}).
function argumentoRpc(v) {
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'number')) return { valor: `{${v.join(',')}}`, cast: '' };
  if (v !== null && typeof v === 'object' && !(v instanceof Date)) return { valor: JSON.stringify(v), cast: '::jsonb' };
  return { valor: v, cast: '' };
}

class Consulta {
  constructor(cliente, tabla) {
    this.cliente = cliente;
    this.tabla = ident(tabla);
    this.op = 'select';
    this.columnas = '*';
    this.devolver = false;
    this.filtros = [];
    this.ordenes = [];
    this.limite = null;
    this.desde = null;
    this.modo = null;
    this.valores = null;
    this.conflicto = null;
  }

  select(columnas = '*') {
    this.columnas = columnas;
    if (this.op !== 'select') this.devolver = true;
    return this;
  }
  insert(v) { this.op = 'insert'; this.valores = Array.isArray(v) ? v : [v]; return this; }
  upsert(v, { onConflict } = {}) { this.op = 'upsert'; this.valores = Array.isArray(v) ? v : [v]; this.conflicto = onConflict; return this; }
  update(v) { this.op = 'update'; this.valores = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c, v) { this.filtros.push([ident(c), '=', v]); return this; }
  neq(c, v) { this.filtros.push([ident(c), '<>', v]); return this; }
  gte(c, v) { this.filtros.push([ident(c), '>=', v]); return this; }
  in(c, lista) { this.filtros.push([ident(c), 'in', lista]); return this; }
  is(c, v) { this.filtros.push([ident(c), 'is', v]); return this; }
  order(c, { ascending = true } = {}) { this.ordenes.push(`${ident(c)} ${ascending ? 'asc' : 'desc'}`); return this; }
  limit(n) { this.limite = Number(n); return this; }
  range(desde, hasta) { this.desde = Number(desde); this.limite = Number(hasta) - Number(desde) + 1; return this; }
  single() { this.modo = 'single'; return this; }
  maybeSingle() { this.modo = 'maybe'; return this; }

  _sql() {
    const params = [];
    const p = (v) => { params.push(v); return '$' + params.length; };
    const where = () => {
      if (!this.filtros.length) return '';
      return ' where ' + this.filtros.map(([c, op, v]) => {
        if (op === 'in') return v.length ? `${c} in (${v.map(p).join(', ')})` : 'false';
        if (op === 'is') return v === null ? `${c} is null` : `${c} is ${v ? 'true' : 'false'}`;
        return `${c} ${op} ${p(v)}`;
      }).join(' and ');
    };
    const tabla = `public.${this.tabla}`;
    const cols = this.columnas === '*' ? '*' : this.columnas.split(',').map((s) => ident(s.trim())).join(', ');
    if (this.op === 'select') {
      let sql = `select ${cols} from ${tabla}${where()}`;
      if (this.ordenes.length) sql += ' order by ' + this.ordenes.join(', ');
      if (this.limite !== null) sql += ` limit ${this.limite}`;
      if (this.desde !== null) sql += ` offset ${this.desde}`;
      return { sql, params };
    }
    // Solo las columnas pedidas, como Supabase: una columna sin permiso de lectura (la huella de
    // tokens_widget) no puede impedir la escritura ni volver con ella.
    const ret = this.devolver ? ` returning ${cols}` : '';
    if (this.op === 'insert' || this.op === 'upsert') {
      const campos = [...new Set(this.valores.flatMap((f) => Object.keys(f)))].map(ident);
      const filas = this.valores.map((f) => `(${campos.map((c) => (c in f ? p(f[c]) : 'default')).join(', ')})`);
      let sql = `insert into ${tabla} (${campos.join(', ')}) values ${filas.join(', ')}`;
      if (this.op === 'upsert') {
        const conf = String(this.conflicto || 'id').split(',').map((s) => ident(s.trim()));
        const set = campos.filter((c) => !conf.includes(c)).map((c) => `${c} = excluded.${c}`);
        sql += ` on conflict (${conf.join(', ')}) do ${set.length ? 'update set ' + set.join(', ') : 'nothing'}`;
      }
      return { sql: sql + ret, params };
    }
    if (this.op === 'update') {
      const set = Object.keys(this.valores).map((c) => `${ident(c)} = ${p(this.valores[c])}`).join(', ');
      return { sql: `update ${tabla} set ${set}${where()}${ret}`, params };
    }
    return { sql: `delete from ${tabla}${where()}${ret}`, params };
  }

  async _ejecutar() {
    try {
      const { sql, params } = this._sql();
      const r = await this.cliente._consultar(sql, params);
      let data = this.op === 'select' || this.devolver ? r.rows : null;
      if (this.modo === 'single') {
        if (!data || data.length !== 1) {
          return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: null, hint: null } };
        }
        data = data[0];
      } else if (this.modo === 'maybe') {
        data = data && data.length ? data[0] : null;
      }
      return { data, error: null };
    } catch (e) {
      return { data: null, error: aError(e) };
    }
  }

  then(resolver, rechazar) { return this._ejecutar().then(resolver, rechazar); }
}

class CanalLocal {
  constructor(cliente, nombre) {
    this.cliente = cliente;
    this.nombre = nombre;
    this.manejadores = [];
  }
  on(tipo, filtro, cb) {
    if (tipo === 'postgres_changes') this.manejadores.push({ filtro, cb });
    return this;
  }
  subscribe(cb) {
    this.cliente._canales.add(this);
    if (cb) setTimeout(() => cb('SUBSCRIBED'), 0);
    return this;
  }
  unsubscribe() { this.cliente._canales.delete(this); return Promise.resolve('ok'); }
}

class ClienteLocal {
  constructor(pg, compartido = null) {
    this.pg = pg;
    this.sesion = null;
    this._escuchas = new Set();
    this._canales = compartido ? compartido._canales : new Set();
    this.local = true;
    const yo = this;
    this.auth = {
      async signInWithPassword({ email, password }) {
        const r = await pg.query('select id, email, clave_hash from auth.users where lower(email) = lower($1)', [String(email || '')]);
        const u = r.rows[0];
        if (!u || !claveValida(password, u.clave_hash)) {
          return { data: { session: null, user: null }, error: { message: 'Invalid login credentials', status: 400, code: 'invalid_credentials' } };
        }
        yo.sesion = { access_token: 'local', user: { id: u.id, email: u.email } };
        yo._avisar('SIGNED_IN');
        return { data: { session: yo.sesion, user: yo.sesion.user }, error: null };
      },
      async signOut() { yo.sesion = null; yo._avisar('SIGNED_OUT'); return { error: null }; },
      async getSession() { return { data: { session: yo.sesion }, error: null }; },
      async getUser() { return { data: { user: yo.sesion ? yo.sesion.user : null }, error: null }; },
      onAuthStateChange(cb) {
        yo._escuchas.add(cb);
        return { data: { subscription: { unsubscribe: () => yo._escuchas.delete(cb) } } };
      },
    };
  }

  _avisar(evento) { for (const cb of this._escuchas) cb(evento, this.sesion); }

  async _consultar(sql, params) {
    const uid = this.sesion ? this.sesion.user.id : '';
    return this.pg.transaction(async (tx) => {
      await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`);
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
      return tx.query(sql, params);
    });
  }

  from(tabla) { return new Consulta(this, tabla); }

  async rpc(funcion, args = {}) {
    try {
      const nombres = Object.keys(args).filter((k) => args[k] !== undefined);
      const params = [];
      const partes = nombres.map((k) => {
        const { valor, cast } = argumentoRpc(args[k]);
        params.push(valor);
        return `${ident(k)} => $${params.length}${cast}`;
      });
      const r = await this._consultar(`select public.${ident(funcion)}(${partes.join(', ')}) as r`, params);
      return { data: r.rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: aError(e) };
    }
  }

  channel(nombre) { return new CanalLocal(this, nombre); }
  removeChannel(canal) { return canal.unsubscribe(); }

  // Reparte un NOTIFY a los canales cuyo filtro coincide, y solo al dueño de la fila
  // (igual que Realtime respeta RLS).
  _repartir(texto) {
    let ev;
    try { ev = JSON.parse(texto); } catch (_) { return; }
    for (const canal of this._canales) {
      const dueño = canal.cliente.sesion && canal.cliente.sesion.user.id;
      if (!dueño || !ev.new || ev.new.propietario !== dueño) continue;
      for (const { filtro, cb } of canal.manejadores) {
        if (filtro.table && filtro.table !== ev.table) continue;
        if (filtro.event && filtro.event !== '*' && filtro.event !== ev.eventType) continue;
        if (filtro.filter) {
          const m = /^(\w+)=eq\.(.+)$/.exec(filtro.filter);
          if (m && String(ev.new[m[1]]) !== m[2]) continue;
        }
        cb({ schema: 'public', table: ev.table, eventType: ev.eventType, new: ev.new, old: {}, commit_timestamp: new Date().toISOString() });
      }
    }
  }

  // Otra "conexion" a la misma base, sin sesion: para probar lo que puede hacer la clave anon.
  comoAnon() { return new ClienteLocal(this.pg, this); }

  // Solo local: crea un usuario de Auth (como hacerlo en el panel de Supabase).
  async crearUsuario(email, password) {
    const r = await this.pg.query(
      'insert into auth.users (email, clave_hash) values ($1, $2) on conflict (email) do update set email = excluded.email returning id',
      [email, hashClave(password)]);
    return r.rows[0].id;
  }

  async cerrar() { await this.pg.close(); }
}

function archivosMigracion() {
  return fs.readdirSync(DIR_MIGRACIONES).filter((f) => f.endsWith('.sql')).sort();
}

// Aplica en orden las migraciones de supabase/migrations que falten, igual que se
// ejecutan en Supabase. Lleva la cuenta en _local.migraciones; una base demo creada
// antes de existir ese registro (con el esquema inicial ya puesto) se marca como tal.
// `omitir` (solo pruebas): nombres de archivo que no se aplican, para simular una base
// de produccion a la que le falta alguna migracion.
//
// HUELLA (v1.7.0): una migracion que aun no se publico puede cambiar despues de que el demo
// la aplicara (paso con la 20261015000000: se le agrego la hora de la venta). Por nombre no
// se notaba y el demo quedaba con la version vieja. Ahora se guarda la huella de cada
// archivo; si cambio, se vuelve a correr ESA y todas las posteriores, en orden (son
// idempotentes, y asi cada funcion queda en su ultima version: correr solo una vieja las
// pisaria). Una base de antes de guardar huellas vuelve a correr solo la ultima aplicada,
// que no tiene posteriores que pisar.
function huellaDe(sql) { return crypto.createHash('sha1').update(sql).digest('hex'); }

async function aplicarMigraciones(pg, omitir = []) {
  await pg.exec(SQL_BASE);
  await pg.exec('create schema if not exists _local; create table if not exists _local.migraciones (nombre text primary key, aplicada_en timestamptz default now());'
    + ' alter table _local.migraciones add column if not exists huella text;');
  const filas = (await pg.query('select nombre, huella from _local.migraciones')).rows;
  const aplicadas = new Map(filas.map((r) => [r.nombre, r.huella]));
  const archivos = archivosMigracion();
  if (!aplicadas.size && (await pg.query("select to_regclass('public.compras') as t")).rows[0].t) {
    await pg.query('insert into _local.migraciones (nombre) values ($1)', [archivos[0]]);
    aplicadas.set(archivos[0], null);
  }
  const sinHuellas = filas.length > 0 && filas.every((r) => !r.huella);
  const ultimaAplicada = archivos.filter((n) => aplicadas.has(n)).pop();
  let rehacer = false;
  for (const nombre of archivos) {
    if (omitir.includes(nombre)) continue;
    const sql = fs.readFileSync(path.join(DIR_MIGRACIONES, nombre), 'utf8');
    const huella = huellaDe(sql);
    if (aplicadas.has(nombre)) {
      const guardada = aplicadas.get(nombre);
      const cambio = guardada ? guardada !== huella : sinHuellas && nombre === ultimaAplicada;
      if (!cambio && !rehacer) {
        if (!guardada) await pg.query('update _local.migraciones set huella = $2 where nombre = $1', [nombre, huella]);
        continue;
      }
      rehacer = true;
      await pg.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query('update _local.migraciones set huella = $2, aplicada_en = now() where nombre = $1', [nombre, huella]);
      });
      continue;
    }
    await pg.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into _local.migraciones (nombre, huella) values ($1, $2)', [nombre, huella]);
    });
  }
  await pg.exec(SQL_TIEMPO_REAL);
}

// Levanta PGlite (en memoria, o persistido en `dir`) con el esquema de Supabase.
async function crearClienteLocal({ dir = null, omitir = [] } = {}) {
  const { PGlite, types } = await import('@electric-sql/pglite');
  const aIso = (v) => new Date(v).toISOString();
  // Numeric e int8 como numero (igual que los devuelve la API de Supabase) y fechas como
  // texto ISO. Ojo: las opciones van en UN objeto; con `new PGlite(undefined, {...})` se
  // ignoran en silencio.
  const pg = new PGlite({
    ...(dir ? { dataDir: dir } : {}),
    parsers: {
      [types.NUMERIC]: Number,
      [types.INT8]: Number,
      [types.DATE]: (v) => v,
      [types.TIMESTAMPTZ]: aIso,
      [types.TIMESTAMP]: aIso,
    },
  });
  await aplicarMigraciones(pg, omitir);
  const cliente = new ClienteLocal(pg);
  await pg.listen(CANAL_NOTIFY, (texto) => cliente._repartir(texto));
  return cliente;
}

module.exports = { crearClienteLocal };
