// backend/services/demo.js — modo demo: la app completa SIN Supabase en la nube.
//
//   npm run demo   -> http://127.0.0.1:3435  (usuario demo@habbo.local / demo1234)
//
// Levanta el Postgres local (PGlite) con el MISMO esquema de supabase/migrations
// (empieza vacio; `npm run demo` importa el unico .xlsx de la raiz, si hay) y permite
// simular eventos de un SniperMercadillo (compra, publicar, recuperar, venta, una venta
// que queda por asignar, el envio del inventario de su keko para la auditoria, lo que ese keko
// tiene a la venta y una oferta que caduca y vuelve del Mercadillo) desde Ajustes. Los eventos pasan por la funcion SQL real registrar_eventos_sniper, con la
// clave "anon", un token de sniper y SOLO el sprite_id del furni, igual que los envia el
// bot desde el VPS.
//
// La base demo se guarda en data/demo-db/ (bórrala para empezar de cero).

const fs = require('fs');
const path = require('path');
const { crearClienteLocal } = require('../db/clienteLocal');

const USUARIO = { email: 'demo@habbo.local', password: 'demo1234' };
const KEKO = 'KekoDemo';

async function crearDemo({ dirDatos }) {
  const dir = path.join(dirDatos, 'demo-db');
  const cliente = await crearClienteLocal({ dir });
  await cliente.crearUsuario(USUARIO.email, USUARIO.password);
  await cliente.auth.signInWithPassword(USUARIO);
  const anon = cliente.comoAnon();
  const rutaToken = path.join(dirDatos, 'demo-token.txt');
  let token = fs.existsSync(rutaToken) ? fs.readFileSync(rutaToken, 'utf8').trim() : null;
  let negocio = null;
  let furnidata = null;
  let contador = 0;

  // Furnis que "compra" el sniper simulado: algunos ya estan en el Mercadillo (suman
  // stock) y otros son nuevos (aparecen sin precio).
  // Decoracion para la foto simulada: un furni que la app NO tenga registrado sale como
  // «no registrado». Lista propia (los CANDIDATOS los compra el Sniper simulado y con el uso
  // acaban todos registrados).
  const DECORACION = ['val15_sakura', 'plant_big_cactus', 'hc_lmp', 'party_floor', 'plant_pineapple', 'rare_fountain', 'plant_yukka', 'edice', 'exe_plant', 'bed_polyfon'];

  const CANDIDATOS = [
    'seaside_ltd26_sanddragon', 'statue_dragon', 'clothing_r26_spider', 'clothing_r26_glitterwings',
    'spyro', 'dragonlamp_shinobi', 'dng_throne', 'fireworks_13',
  ];

  async function preparar(servicios) {
    negocio = servicios.negocio;
    furnidata = servicios.furnidata;
    const tokens = await negocio.listarTokens();
    if (!token || !tokens.some((t) => token.startsWith(t.prefijo) && !t.revocado)) {
      token = (await negocio.crearToken('VPS demo')).token;
      fs.writeFileSync(rutaToken, token);
    }
  }

  const azar = (lista) => lista[Math.floor(Math.random() * lista.length)];

  // Arma un evento con lo que mandaria el bot: tipo, id unico, sprite_id y hotel.
  async function armarEvento(tipo) {
    contador++;
    const id = `${tipo === 'compra' ? 'cmp' : tipo === 'publicar' ? 'pub' : 'rec'}_${Date.now()}_${contador}`;
    if (tipo === 'compra') {
      const f = azar(CANDIDATOS.map((c) => furnidata.porClase(c)).filter(Boolean));
      if (!f) throw new Error('El catalogo de Habbo.es no esta disponible para simular.');
      return {
        tipo_evento: 'compra', id_externo: id, sprite_id: f.sprite_id, tipo: f.tipo,
        cantidad: 1 + Math.floor(Math.random() * 3), precio: azar([2, 5, 45, 90, 120, 300]),
        moneda: 'creditos', hotel: 'es', notas: Math.random() < 0.3 ? 'Costo extra: 10 diamantes' : undefined,
      };
    }
    const furnis = (await negocio.listarFurnis()).filter((f) => f.sprite_id !== null && (tipo === 'publicar'
      ? f.stock - f.unidades_publicadas > 0
      : f.unidades_publicadas > 0));
    if (!furnis.length) throw new Error(tipo === 'publicar' ? 'No hay stock con sprite_id para publicar.' : 'No hay nada publicado para recuperar.');
    const f = azar(furnis);
    if (tipo === 'publicar') {
      const disponible = f.stock - f.unidades_publicadas;
      const base = f.lista_max_cr || Math.ceil((f.costo_promedio_cr || 10) * 1.3);
      return {
        tipo_evento: 'publicar', id_externo: id, sprite_id: f.sprite_id, tipo: f.tipo,
        cantidad: Math.min(disponible, 1 + Math.floor(Math.random() * 2)), precio_lista: Math.round(base), moneda: 'creditos', hotel: 'es',
      };
    }
    return { tipo_evento: 'recuperar', id_externo: id, sprite_id: f.sprite_id, tipo: f.tipo, cantidad: 1, hotel: 'es' };
  }

  // La mano de KekoDemo tal como la enviaria el Sniper: lo de ese keko y lo sin keko (lo
  // de los kekos manuales esta en otra cuenta), con diferencias y un furni de decoracion.
  // Como el Sniper real, manda lo que costo cada furni segun su cartera y, desde la
  // migracion 20261010000000, un elemento por cada precio de compra (del lote mas antiguo
  // al mas nuevo), con todos los numeros LTD del furni en el primero. El primer furni trae
  // 4 de mas: 2 de un lote fundido (el bot junta sus lotes mas antiguos cuando pasa de 8
  // precios: costo_medio), 1 a otro precio y 1 cuyo costo el Sniper no conoce (tres lineas
  // en la bandeja, solo la primera con el aviso de promedio); al segundo le falta 1; y de la
  // decoracion conoce el costo promedio de 5 de 12.
  async function simularInventario() {
    const [furnis, compras] = await Promise.all([negocio.listarFurnis(), negocio.listarCompras()]);
    const porId = new Map(furnis.filter((f) => f.sprite_id !== null).map((f) => [f.id, f]));
    const tramos = new Map();   // furni -> Map(costo -> elemento), en orden de compra
    const enMano = compras.filter((c) => c.estado === 'comprado' && porId.has(c.furni_id) && (!c.keko || c.keko === 'KekoDemo'))
      .sort((a, b) => String(a.fecha_compra || '').localeCompare(String(b.fecha_compra || '')) || a.id - b.id);
    for (const c of enMano) {
      const f = porId.get(c.furni_id);
      const clave = f.tipo + ':' + f.sprite_id;
      if (!tramos.has(clave)) tramos.set(clave, new Map());
      const costo = Math.round(Number(c.precio_compra_cr || 0) * 100) / 100;
      const t = tramos.get(clave).get(costo) || { sprite_id: f.sprite_id, tipo: f.tipo, cantidad: 0, ltds: [], costo_unidad: costo, unidades_con_costo: 0 };
      t.cantidad += c.cantidad;
      t.unidades_con_costo += c.cantidad;
      if (c.numero_ltd) t.ltds.push(c.numero_ltd);
      tramos.get(clave).set(costo, t);
    }
    const grupos = [...tramos.values()].map((m) => [...m.values()]);
    if (grupos[0]) {
      const { sprite_id, tipo, costo_unidad } = grupos[0][0];
      const base = Math.max(10, Math.round(costo_unidad));
      grupos[0].push({ sprite_id, tipo, cantidad: 2, costo_unidad: base + 15.5, costo_medio: true },
        { sprite_id, tipo, cantidad: 2, costo_unidad: base + 40, unidades_con_costo: 1 });
    }
    for (const g of grupos) {
      const ltds = g.flatMap((t) => t.ltds || []);
      g.forEach((t) => { delete t.ltds; });
      if (ltds.length) g[0].ltds = ltds;
    }
    if (grupos[1]) {
      const ultimo = grupos[1][grupos[1].length - 1];
      ultimo.cantidad -= 1;
      ultimo.unidades_con_costo = Math.max(1, ultimo.unidades_con_costo - 1);
    }
    const lista = grupos.flat().filter((t) => t.cantidad > 0);
    const registrados = new Set(furnis.filter((f) => f.sprite_id !== null).map((f) => f.tipo + ':' + f.sprite_id));
    const deco = DECORACION.map((c) => furnidata.porClase(c)).find((f) => f && !registrados.has(f.tipo + ':' + f.sprite_id));
    if (deco) lista.push({ sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 12, costo_unidad: 3.4, unidades_con_costo: 5, costo_medio: true });
    const r = await anon.rpc('auditar_inventario', { token_sniper: token, keko: KEKO, hotel: 'es', inventario: lista });
    if (r.error) throw new Error(r.error.message);
    return r.data;
  }

  // Una venta del mercadillo como la envia el Sniper (pestaña «vendido»): una unidad, con su
  // id de venta, su keko, el precio de lista y la hora exacta (migracion 20261015000000).
  //   porAsignar = false: una unidad publicada del Sniper demo (en KekoDemo o sin keko).
  //   porAsignar = true: una venta de ANTES de que se publicara ese furni (10 min antes de
  //     su primera publicacion): la base no la casa con ningun lote y queda por asignar. Si
  //     no hay ninguno asi, la venta de un furni que la app no tiene registrado.
  async function armarVenta(porAsignar) {
    const [furnis, compras] = await Promise.all([negocio.listarFurnis(), negocio.listarCompras()]);
    const porId = new Map(furnis.filter((f) => f.sprite_id !== null).map((f) => [f.id, f]));
    const lotes = compras.filter((c) => c.estado === 'publicado' && porId.has(c.furni_id) && (!c.keko || c.keko === KEKO)
      && (c.moneda_lista || 'creditos') === 'creditos');
    contador++;
    const base = { tipo_evento: 'venta', id_externo: `ven_demo_${Date.now()}_${contador}`, oferta_id: null, hotel: 'es', keko: KEKO };
    let lote = null;
    let fecha = Date.now();
    if (!porAsignar) {
      if (!lotes.length) throw new Error('No hay nada publicado del Sniper demo (KekoDemo o sin keko) para vender: simula antes una compra y una publicación.');
      lote = azar(lotes);
    } else {
      const porFurni = new Map();
      for (const l of lotes) { if (!porFurni.has(l.furni_id)) porFurni.set(l.furni_id, []); porFurni.get(l.furni_id).push(l); }
      const conFecha = [...porFurni.values()].filter((ls) => ls.every((l) => l.publicado_en));
      if (conFecha.length) {
        const ls = azar(conFecha);
        lote = ls[0];
        fecha = Math.min(...ls.map((l) => new Date(l.publicado_en).getTime())) - 10 * 60 * 1000;
      } else {
        const registrados = new Set(furnis.filter((f) => f.sprite_id !== null).map((f) => f.tipo + ':' + f.sprite_id));
        const deco = DECORACION.map((c) => furnidata.porClase(c)).find((f) => f && !registrados.has(f.tipo + ':' + f.sprite_id));
        if (!deco) throw new Error('No hay con qué simular una venta por asignar.');
        return { ...base, sprite_id: deco.sprite_id, tipo: deco.tipo, precio: 50, numero_ltd: null, fecha };
      }
    }
    const f = porId.get(lote.furni_id);
    return { ...base, sprite_id: f.sprite_id, tipo: f.tipo, precio: Math.max(1, Math.round(Number(lote.precio_lista))), numero_ltd: lote.numero_ltd || null, fecha };
  }

  // Lo que vuelve del Mercadillo (migracion 20261017000000): la oferta de un lote publicado
  // en KekoDemo caduca sin venderse y el furni vuelve a la mano. El demo no puede esperar 7
  // dias: envejece ese lote 8 dias en la base local y manda la foto que mandaria el Sniper
  // (la ultima de KekoDemo, o lo que tiene en mano, con esas unidades de vuelta). La base lo
  // devuelve sola a Comprado y lo anota: llega el aviso como con el Sniper real.
  async function simularRegreso() {
    const [furnis, compras] = await Promise.all([negocio.listarFurnis(), negocio.listarCompras()]);
    const porId = new Map(furnis.filter((f) => f.sprite_id !== null).map((f) => [f.id, f]));
    const publicados = compras.filter((c) => c.estado === 'publicado' && c.keko === KEKO && porId.has(c.furni_id));
    if (!publicados.length) {
      throw new Error('No hay nada publicado en KekoDemo: simula antes el «Inventario» (el Sniper demo aprende su keko), una compra y una publicación.');
    }
    const lote = azar(publicados);
    const f = porId.get(lote.furni_id);
    await cliente.pg.query("update public.compras set publicado_en = now() - interval '8 days' where id = $1", [lote.id]);

    const mismoFurni = (c) => { const g = porId.get(c.furni_id); return g && g.sprite_id === f.sprite_id && g.tipo === f.tipo; };
    const enMano = compras.filter((c) => c.estado === 'comprado' && c.keko === KEKO && mismoFurni(c)).reduce((s, c) => s + c.cantidad, 0);
    const previa = (await cliente.pg.query('select furnis from public.inventario_habbo where keko = $1', [KEKO])).rows[0];
    let lista;
    if (previa && Array.isArray(previa.furnis)) {
      lista = previa.furnis.map((x) => ({ ...x }));
    } else {
      const mano = new Map();
      for (const c of compras) {
        if (c.estado !== 'comprado' || c.keko !== KEKO || !porId.has(c.furni_id)) continue;
        const g = porId.get(c.furni_id);
        const e = mano.get(g.tipo + ':' + g.sprite_id) || { sprite_id: g.sprite_id, tipo: g.tipo, cantidad: 0, ltds: [] };
        e.cantidad += c.cantidad;
        if (c.numero_ltd) e.ltds.push(c.numero_ltd);
        mano.set(g.tipo + ':' + g.sprite_id, e);
      }
      lista = [...mano.values()];
    }
    let el = lista.find((x) => Number(x.sprite_id) === f.sprite_id && (x.tipo || 'suelo') === f.tipo);
    if (!el) { el = { sprite_id: f.sprite_id, tipo: f.tipo, cantidad: 0, ltds: [] }; lista.push(el); }
    el.cantidad = Math.max(Number(el.cantidad) || 0, enMano) + lote.cantidad;
    if (lote.numero_ltd) el.ltds = [...new Set([...(el.ltds || []), lote.numero_ltd])];
    const r = await anon.rpc('auditar_inventario', { token_sniper: token, keko: KEKO, hotel: 'es', inventario: lista });
    if (r.error) throw new Error(r.error.message);
    if (!Array.isArray(r.data.regresos)) throw new Error('Falta la migración 20261017000000_regreso_mercadillo.sql en la base del demo.');
    return { ...r.data, lote_id: lote.id };
  }

  // Lo que KekoDemo tiene a la venta (migraciones 20261020000000 y 20261021000000): las ofertas
  // de lo publicado en la app, con las diferencias que la Auditoria debe contar: una con otro
  // precio, una que ya no esta (si hay varias), una unidad de la mano que ya se publico en Habbo
  // y un furni que la app no tiene. Como el Sniper real, manda la lectura y detras el inventario.
  async function simularMercadillo() {
    const [furnis, compras] = await Promise.all([negocio.listarFurnis(), negocio.listarCompras()]);
    const porId = new Map(furnis.filter((f) => f.sprite_id !== null).map((f) => [f.id, f]));
    const previa = (await cliente.pg.query('select furnis from public.inventario_habbo where keko = $1', [KEKO])).rows[0];
    if (!previa) throw new Error('Simula antes el «Inventario»: el Sniper demo aprende ahí su keko.');
    const H168 = 168 * 3600000;
    const ahora = Date.now();
    const suyos = compras.filter((c) => c.keko === KEKO && porId.has(c.furni_id));
    let id = ahora;
    const oferta = (f, precio, publicada, ltd) => ({ offer_id: ++id, sprite_id: f.sprite_id, tipo: f.tipo, precio_lista: precio,
      caduca_en: Math.floor(publicada / 60000) * 60000 + H168, numero_ltd: ltd || null });
    const ofertas = [];
    for (const l of suyos) {
      if (l.estado !== 'publicado' || (l.moneda_lista || 'creditos') !== 'creditos') continue;
      const publicada = l.publicado_en ? new Date(l.publicado_en).getTime() : ahora;
      for (let i = 0; i < l.cantidad && ahora - publicada < H168; i++) ofertas.push(oferta(porId.get(l.furni_id), Math.round(Number(l.precio_lista)), publicada, l.numero_ltd));
    }
    if (ofertas.length > 1) ofertas.pop();
    if (ofertas.length) ofertas[0].precio_lista += 5;
    const foto = previa.furnis.map((x) => ({ ...x }));
    // Lo ultimo que llego a la mano, de un furni sin nada publicado (con algo publicado, su oferta
    // casaria con ese lote): en Habbo queda una menos de las que dice la app, y esta a la venta.
    const publicados = new Set(suyos.filter((l) => l.estado === 'publicado').map((l) => l.furni_id));
    const enMano = suyos.filter((l) => l.estado === 'comprado');
    const mano = enMano.slice().sort((a, b) => b.id - a.id).find((l) => !l.numero_ltd && !publicados.has(l.furni_id));
    if (mano) {
      const f = porId.get(mano.furni_id);
      const quedan = enMano.filter((l) => l.furni_id === f.id).reduce((n, l) => n + l.cantidad, 0) - 1;
      const e = foto.find((x) => x.sprite_id === f.sprite_id && x.tipo === f.tipo);
      if (e) e.cantidad = quedan;
      else foto.push({ sprite_id: f.sprite_id, tipo: f.tipo, cantidad: quedan });
      ofertas.push(oferta(f, Math.max(2, Math.round(Number(mano.precio_compra_cr || 10) * 1.4)), ahora - 25 * 60000));
    }
    const registrados = new Set(furnis.filter((f) => f.sprite_id !== null).map((f) => f.tipo + ':' + f.sprite_id));
    const deco = DECORACION.map((c) => furnidata.porClase(c)).filter((f) => f && !registrados.has(f.tipo + ':' + f.sprite_id)).pop();
    if (deco) ofertas.push(oferta(deco, 250, ahora - 26 * 3600000));
    const r = await anon.rpc('auditar_mercadillo', { token_sniper: token, keko: KEKO, hotel: 'es', leida_en: ahora, ofertas });
    if (r.error) throw new Error(r.error.message);
    if (!r.data.guardada) throw new Error('La base no guardó la foto del Mercadillo: ' + r.data.causa);
    const inv = await anon.rpc('auditar_inventario', { token_sniper: token, keko: KEKO, hotel: 'es', inventario: foto.filter((x) => x.cantidad > 0) });
    if (inv.error) throw new Error(inv.error.message);
    return { ...r.data, ofertas: ofertas.length };
  }

  async function simularEvento(tipo) {
    if (tipo === 'inventario') return simularInventario();
    if (tipo === 'mercadillo') return simularMercadillo();
    if (tipo === 'regreso') return simularRegreso();
    if (!['compra', 'publicar', 'recuperar', 'venta', 'venta-por-asignar'].includes(tipo)) throw new Error('Tipo de evento no valido.');
    const evento = tipo.startsWith('venta') ? await armarVenta(tipo === 'venta-por-asignar') : await armarEvento(tipo);
    const r = await anon.rpc('registrar_eventos_sniper', { token_sniper: token, eventos: [evento] });
    if (r.error) throw new Error(r.error.message);
    return r.data;
  }

  return { cliente, preparar, simularEvento, usuario: USUARIO };
}

module.exports = { crearDemo, USUARIO_DEMO: USUARIO };
