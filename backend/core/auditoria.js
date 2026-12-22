// backend/core/auditoria.js — une las dos comparaciones de un keko (la mano y el Mercadillo)
// en UNA lista: cada furni sale una sola vez, con sus dos cuentas (v2.2.0, fase 3).
//
// La base (migracion 20261021000000) entrega los hechos; aqui se decide como se cuentan, sin
// Electron ni base de datos, para que npm run verificar lo pruebe. Lo usan la vista de la
// Auditoria, el numero del menu y los avisos, asi los tres dicen siempre lo mismo.
//
//   caja        una diferencia del Mercadillo de un furni (sin_publicar, volvieron...). Va dentro
//               de la tarjeta del furni si la mano tambien tiene una diferencia (sobrante,
//               faltante o LTD); si no, en su propia tarjeta («En el Mercadillo»).
//   aclarandose lo recien movido: el evento o la oferta llego hace un momento y falta la foto
//               que lo confirma. 10 minutos como mucho; no cuenta en el menu ni avisa.
//
// Lo que la lectura del Mercadillo NO puede juzgar no se muestra como diferencia:
//   - lo que publicaste en la app despues de leerla (`nuevas`);
//   - lo que se vendio despues de leerla;
//   - las ofertas que quitaste de la auditoria.
// Y si quitaste de la auditoria lo que sobra en la mano, eso no es lo que volvio: esas
// unidades cuentan como «ya no esta a la venta».
//
// Sin foto del Mercadillo de ese keko, todo queda exactamente como antes.

const ACLARAR_MS = 10 * 60 * 1000;
// Sin cambios, el Sniper manda la lectura una vez por hora: 3 horas sin una es que esta apagado.
const VIEJA_MS = 3 * 60 * 60 * 1000;
const CUENTAN = ['sobrante', 'faltante', 'ltd'];

const num = (v) => Number(v) || 0;
const ms = (v) => (v ? new Date(v).getTime() : 0);
const claveDe = (f) => (f.tipo || '?') + ':' + f.sprite_id;
const suma = (lista, campo) => lista.reduce((s, x) => s + num(x[campo]), 0);

// Las primeras `n` unidades de una lista de lotes → [tomadas, resto].
function tomar(lotes, n) {
  const tomadas = []; const resto = [];
  let quedan = n;
  for (const l of lotes) {
    const t = Math.min(quedan, num(l.cantidad));
    if (t > 0) tomadas.push({ ...l, cantidad: t });
    if (num(l.cantidad) > t) resto.push({ ...l, cantidad: num(l.cantidad) - t });
    quedan -= t;
  }
  return [tomadas, resto];
}

// Lo que ya no esta a la venta de un furni (y numero): cuanto volvio a la mano, cuanto no esta en
// ningun lado y cuanto se publico despues de la lectura. `sobra`: lo que la mano tiene de mas.
function noEstan(filas, m, sobra) {
  const de = (caso) => filas.find((f) => f.caso === caso);
  const v = de('volvieron'); const s = de('sin_oferta');
  const una = v || s;
  if (!una) return { cajas: [], nuevas: 0 };
  const leida = ms(m.leida_en);
  const nuevos = (una.lotes || []).filter((l) => ms(l.publicado_en) > leida);
  const lotes = (una.lotes || []).filter((l) => ms(l.publicado_en) <= leida);
  const nuevas = suma(nuevos, 'cantidad');
  let volvieron = v ? num(v.unidades) : 0;
  let faltan = s ? num(s.unidades) : 0;
  const quita = Math.min(volvieron, nuevas);
  volvieron -= quita;
  faltan = Math.max(0, faltan - (nuevas - quita));
  if (una.numero_ltd === null || una.numero_ltd === undefined) {
    const de_mas = Math.min(volvieron, sobra);
    faltan += volvieron - de_mas;
    volvieron = de_mas;
  }
  const [aMano, resto] = tomar(lotes, volvieron);
  const cajas = [];
  const primera = (x, y) => (x || y).primera_vez;
  if (volvieron > 0) cajas.push({ ...una, caso: 'volvieron', unidades: volvieron, lotes: aMano, primera_vez: primera(v, s) });
  if (faltan > 0) cajas.push({ ...una, caso: 'sin_oferta', unidades: faltan, lotes: tomar(resto, faltan)[0], primera_vez: primera(s, v) });
  if (nuevas > 0) cajas.push({ ...una, caso: 'recien', unidades: nuevas, lotes: nuevos, primera_vez: null, desde: Math.max(...nuevos.map((l) => ms(l.publicado_en))) });
  return { cajas, nuevas };
}

// Ofertas que la app no conoce, sin las que quitaste ni las que ya vendio.
function sueltas(f) {
  const n = num(f.unidades) - num(f.quitadas) - num(f.vendidas_despues);
  if (n < 1) return [];
  const ofertas = (f.ofertas || []).filter((o) => !o.quitada).slice(-n);
  return ofertas.length ? [{ ...f, unidades: ofertas.length, ofertas }] : [];
}

// { desde, hasta, falta } si esa caja todavia se esta aclarando; null si ya es una diferencia.
//   falta: 'completa' (la lectura llego con errores) · 'lectura' (hay un evento mas nuevo que
//   ella) · 'inventario' (la foto de la mano es de antes) · 'venta' (quiza ya viene en camino).
function aclarando(c, m, ahora) {
  const evento = ms(c.evento_en);
  const desde = c.desde || ms(c.primera_vez) || evento;
  if (!desde || ahora - desde >= ACLARAR_MS) return null;
  const falta = c.caso === 'recien' ? 'lectura'
    : num(m.errores) > 0 ? 'completa'
      : evento > ms(m.leida_en) ? 'lectura'
        : evento || ms(m.inventario_en) < ms(m.leida_en) ? 'inventario'
          : c.caso === 'sin_oferta' ? 'venta' : null;
  return falta ? { desde, hasta: desde + ACLARAR_MS, falta } : null;
}

// datos: lo de auditoria_con_mercadillo (o un keko de resumen_auditoria_mercadillo).
//   → { filas, mercado, aclarando, pendientes, hasta, mercadillo }
//   filas       las de la mano; las que cuentan llevan `mercado` { cajas, venta, siguen, nuevas }
//   mercado     tarjetas de los furnis que solo difieren en el Mercadillo
//   aclarando   lo que se esta aclarando (ni en filas ni en mercado)
//   hasta       cuando deja de aclararse lo primero (ms), o null
function unirAuditoria(datos, ahora = Date.now()) {
  const filas = datos.filas || [];
  const m = datos.mercadillo || null;
  if (!m) {
    return { filas, mercado: [], aclarando: [], hasta: null, mercadillo: null,
      pendientes: filas.filter((f) => CUENTAN.includes(f.categoria)).length };
  }
  const enMano = new Map(filas.filter((f) => CUENTAN.includes(f.categoria)).map((f) => [claveDe(f), f]));
  const cuentas = new Map((m.cuentas || []).map((c) => [claveDe(c), c]));
  const recientes = new Map((datos.recientes || []).map((r) => [num(r.sprite_id), ms(r.en)]));

  // 1. Las cajas de cada furni.
  const cajas = new Map();
  const nuevas = new Map();
  const sumar = (clave, lista) => cajas.set(clave, [...(cajas.get(clave) || []), ...lista]);
  const vistos = new Set();
  for (const f of m.furnis || []) {
    const clave = claveDe(f);
    if (f.caso === 'volvieron' || f.caso === 'sin_oferta') {
      const grupo = clave + '#' + (f.numero_ltd || '');
      if (vistos.has(grupo)) continue;
      vistos.add(grupo);
      const fila = enMano.get(clave);
      const r = noEstan((m.furnis || []).filter((x) => claveDe(x) === clave && (x.numero_ltd || null) === (f.numero_ltd || null)), m,
        Math.max(0, fila ? num(fila.diferencia) : 0));
      sumar(clave, r.cajas);
      nuevas.set(clave, (nuevas.get(clave) || 0) + r.nuevas);
    } else if (f.caso === 'sin_registrar' || f.caso === 'dudoso') sumar(clave, sueltas(f));
    else sumar(clave, [f]);
  }
  for (const [clave, lista] of cajas) {
    cajas.set(clave, lista.map((c) => ({ ...c, aclarando: aclarando(c, m, ahora) }))
      // Lo publicado despues de la lectura: o se esta aclarando, o la lectura no dice nada.
      .filter((c) => c.caso !== 'recien' || c.aclarando));
  }

  // 2. Las tarjetas.
  const salida = { filas: [], mercado: [], aclarando: [] };
  const seAclara = (x) => {
    const lista = x.cajas.filter((c) => c.aclarando);
    const t = [...lista.map((c) => c.aclarando), ...(x.reciente ? [x.reciente] : [])];
    const ultima = t.reduce((a, b) => (b.desde > a.desde ? b : a));
    const caja = lista.find((c) => c.aclarando === ultima);
    salida.aclarando.push({ sprite_id: x.sprite_id, tipo: x.tipo, furni_id: x.furni_id, nombre: x.nombre, caso: caja ? caja.caso : 'evento',
      unidades: caja ? num(caja.unidades) : Math.abs(num(x.diferencia)) || 1, ...ultima, hasta: Math.min(...t.map((y) => y.hasta)) });
  };
  for (const f of filas) {
    const clave = claveDe(f);
    if (!enMano.has(clave) || enMano.get(clave) !== f) { salida.filas.push(f); continue; }
    const suyas = cajas.get(clave) || [];
    cajas.delete(clave);
    const evento = recientes.get(num(f.sprite_id)) || 0;
    const reciente = evento && ahora - evento < ACLARAR_MS ? { desde: evento, hasta: evento + ACLARAR_MS, falta: 'inventario' } : null;
    // La diferencia de la mano se explica con lo que se esta aclarando en el Mercadillo.
    const casos = f.categoria === 'faltante' ? ['sin_publicar'] : f.categoria === 'sobrante' ? ['volvieron', 'recien'] : [];
    const explicadas = suma(suyas.filter((c) => c.aclarando && casos.includes(c.caso)), 'unidades');
    if (suyas.every((c) => c.aclarando) && (reciente || (explicadas > 0 && explicadas >= Math.abs(num(f.diferencia))))) {
      seAclara({ ...f, cajas: suyas, reciente });
      continue;
    }
    const c = cuentas.get(clave);
    const fuera = suma(suyas.filter((x) => x.caso === 'volvieron' || x.caso === 'sin_oferta'), 'unidades');
    const venta = c ? { habbo: num(c.habbo.venta), app: num(c.app.venta) } : { habbo: 0, app: 0 };
    const sin = nuevas.get(clave) || 0;
    salida.filas.push({ ...f, mercado: { cajas: suyas, venta, nuevas: sin, siguen: Math.max(0, venta.app - fuera - sin) } });
  }
  for (const lista of cajas.values()) {
    if (!lista.length) continue;
    const { sprite_id, tipo, furni_id, nombre } = lista[0];
    const c = cuentas.get(claveDe(lista[0])) || null;
    const x = { sprite_id, tipo, furni_id, nombre, cajas: lista, habbo: c ? c.habbo : null, app: c ? c.app : null };
    if (lista.every((y) => y.aclarando)) seAclara(x);
    else salida.mercado.push({ ...x, decide: lista.some((y) => !y.aclarando && y.caso !== 'dudoso') });
  }

  // 3. Cuantas unidades hay de cada cosa (las etiquetas de «En el Mercadillo»).
  const todas = [...salida.filas.flatMap((f) => (f.mercado ? f.mercado.cajas : [])), ...salida.mercado.flatMap((x) => x.cajas)];
  const firmes = (casos) => suma(todas.filter((c) => !c.aclarando && casos.includes(c.caso)), 'unidades');
  const cambios = todas.filter((c) => !c.aclarando && c.caso === 'precio_distinto').flatMap((c) => c.correccion || []);
  const soloHora = suma(cambios.filter((x) => x.que === 'hora'), 'cantidad');
  const r = m.resumen || {};
  const quitadas = (m.quitadas || []).length;
  const conteo = {
    cuadran: num(r.cuadran),
    ofertas: Math.max(num(r.cuadran), num(r.cuadran) + num(r.sin_publicar) + num(r.precio_distinto) + num(r.sin_registrar) + num(r.dudosos) - quitadas),
    no_estan: firmes(['volvieron', 'sin_oferta']), otro_precio: suma(cambios, 'cantidad') - soloHora, otra_hora: soloHora,
    sin_publicar: firmes(['sin_publicar']), sin_registrar: firmes(['sin_registrar']), dudosas: firmes(['dudoso']),
    aclarandose: suma(todas.filter((c) => c.aclarando), 'unidades') + suma(salida.aclarando.filter((x) => x.caso !== 'evento'), 'unidades'),
    quitadas, sin_sprite: num(r.publicadas_sin_sprite),
  };
  const horas = [...salida.aclarando.map((x) => x.hasta), ...todas.filter((c) => c.aclarando).map((c) => c.aclarando.hasta)];
  return {
    ...salida,
    pendientes: salida.filas.filter((f) => CUENTAN.includes(f.categoria)).length + salida.mercado.filter((x) => x.decide).length,
    hasta: horas.length ? Math.min(...horas) : null,
    mercadillo: { leida_en: m.leida_en, recibido_en: m.recibido_en, inventario_en: m.inventario_en, errores: num(m.errores),
      vieja: ahora - ms(m.leida_en) >= VIEJA_MS, conteo, quitadas: m.quitadas || [] },
  };
}

module.exports = { unirAuditoria, tomar, ACLARAR_MS, VIEJA_MS };
