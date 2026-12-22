// public/js/core/auditoria.js — lo que la Auditoria dice de cada diferencia del Mercadillo
// (v2.2.0, fase 3; maqueta aprobada el 21-12-2026, decisiones 1 a 6).
//
// Puro, sin React: lo prueba npm run verificar. Que sale en cada tarjeta, que se esta
// aclarando y que cuenta en el menu lo decide el servidor (backend/core/auditoria.js); aqui,
// los textos y las cuentas de los formularios.

// Las primeras `n` unidades de una lista de lotes (en su orden): [{ lote_id, cantidad }].
export function tomarLotes(lotes, n) {
  var quedan = n;
  var tomas = [];
  (lotes || []).forEach(function (l) {
    var t = Math.min(quedan, l.cantidad);
    if (t > 0) { tomas.push({ lote_id: l.lote_id, cantidad: t }); quedan -= t; }
  });
  return tomas;
}

// Las ofertas de un furni juntas por precio (un LTD con numero, solo): lo que mas hay primero.
export function porPrecio(ofertas) {
  var grupos = [];
  (ofertas || []).forEach(function (o) {
    var ltd = o.numero_ltd || null;
    var g = ltd ? null : grupos.find(function (x) { return !x.numero_ltd && x.precio === o.precio; });
    if (!g) { g = { precio: o.precio, numero_ltd: ltd, ofertas: [] }; grupos.push(g); }
    g.ofertas.push(o);
  });
  return grupos.sort(function (a, b) { return b.ofertas.length - a.ofertas.length || a.precio - b.precio || (a.numero_ltd || 0) - (b.numero_ltd || 0); });
}

// La mas antigua de una lista de ofertas o de lotes: desde cuando estan a la venta.
export function desdeCuando(lista) {
  return (lista || []).map(function (o) { return o.publicado_en; }).filter(Boolean).sort()[0] || null;
}

// Un faltante sin lo que ya explica el Mercadillo (esta a la venta): lo que queda por decidir.
// La fila que usan «Las vendí…», «Están en otro keko» y «Borrar».
export function sinExplicar(f) {
  var cajas = ((f.mercado && f.mercado.cajas) || []).filter(function (c) { return c.caso === 'sin_publicar'; });
  if (!cajas.length) return f;
  var numeros = cajas.map(function (c) { return c.numero_ltd; }).filter(Boolean);
  var n = cajas.reduce(function (s, c) { return s + c.unidades; }, 0);
  return Object.assign({}, f, {
    diferencia: Math.min(0, f.diferencia + n),
    ltds_faltantes: (f.ltds_faltantes || []).filter(function (x) { return numeros.indexOf(x) === -1; }),
    lotes_ltd_faltantes: (f.lotes_ltd_faltantes || []).filter(function (l) { return numeros.indexOf(l.numero_ltd) === -1; }),
  });
}

// Publicar o corregir segun una lectura que ya se quedo atras seria adivinar: con un aviso del
// Sniper mas nuevo que las fotos se espera a la siguiente.
export function hayQueEsperar(c) {
  return !!c.evento_en && (c.caso === 'sin_publicar' || c.caso === 'precio_distinto' || c.caso === 'sin_registrar');
}

// Que mirar antes de decidir (decision 4), o null si no hay nada que explicar. Mientras la app no
// corrija nada del Mercadillo por su cuenta, ningun texto da a entender que otras veces si lo hace.
export function porque(c) {
  if (hayQueEsperar(c)) return 'El Sniper avisó de un movimiento de este furni después de leer el Mercadillo: espera a la siguiente lectura (una hora, como mucho).';
  if (c.caso === 'volvieron') {
    return c.unidades === 1 ? 'No lo hace sola: también pudo venderse y llegarte otra igual.'
      : 'No lo hace sola: también pudieron venderse ' + c.unidades + ' y llegarte otras ' + c.unidades + ' iguales.';
  }
  if (c.caso !== 'sin_publicar' && c.caso !== 'precio_distinto') return null;
  if (c.freno === 'foto_incompleta') return 'La última lectura del Mercadillo llegó incompleta: compruébalo en Habbo antes de decidir.';
  if (c.freno === 'no_cuadra') {
    return 'Las cuentas no cuadran: en Habbo hay ' + (c.habbo.mano + c.habbo.venta) + ' en total y en la app ' + (c.app.mano + c.app.venta) + '. Compruébalo antes de decidir.';
  }
  if (c.freno === 'ltd_sin_numero') return 'La app no sabe qué número es este lote: compruébalo en Habbo.';
  if (c.freno === 'evento_posterior') return 'Este furni cambió en la app después de las fotos: compruébalo antes de decidir.';
  return 'Por ahora la app no corrige esto sola: hazlo tú con un clic.';
}

// «Se esta aclarando»: que se vio y que falta para saberlo.
var QUE = { sin_publicar: 'salió a la venta', sin_registrar: 'salió a la venta', dudoso: 'salió a la venta', volvieron: 'dejó de estar a la venta',
  sin_oferta: 'dejó de estar a la venta', precio_distinto: 'cambió de precio', recien: 'se acaba de publicar en la app', evento: 'el Sniper avisó de un movimiento' };
var FALTA = { completa: 'falta una lectura completa del Mercadillo', lectura: 'falta la siguiente lectura del Mercadillo',
  inventario: 'falta la siguiente foto del inventario', venta: 'puede que su venta esté por llegar' };
export function textoAclarando(x) {
  return { que: QUE[x.caso] || QUE.evento, falta: FALTA[x.falta] || FALTA.lectura };
}

// Que cambia en un lote: el boton de «corregir» lo dice con palabras.
export function textoCorregir(cambios) {
  var x = cambios[0];
  if (cambios.length === 1 && x.numero_ltd) return 'Es el #' + x.numero_ltd + ': poner número' + (x.que === 'hora' ? '' : ' y precio');
  if (cambios.every(function (c) { return c.que === 'hora'; })) return 'Poner la hora de Habbo';
  var precios = cambios.map(function (c) { return c.precio; }).filter(function (p, i, a) { return a.indexOf(p) === i; });
  return precios.length === 1 ? { precio: precios[0] } : 'Poner los precios de Habbo';
}
