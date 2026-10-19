// public/js/core/precio.js — cambiar el precio de lista de lo publicado en un keko manual
// (v2.1.0, migracion 20261018000000).
//
// Maqueta aprobada por el dueño el 19-10-2026 (decisiones 1A a 6A): en un keko manual el
// precio se cambia con un clic (en uno con Sniper, nunca: lo controla el Sniper desde Habbo);
// si la fila tiene varios precios, se elige cual y cuantas unidades; si son menos que las de
// un lote, el lote se divide. Solo en creditos (el Mercadillo de Habbo vende en creditos).
//
// `planCambioPrecio` dice EXACTAMENTE lo que va a hacer cambiar_precio_lista: los lotes del
// grupo de lo publicado hace mas tiempo a lo mas nuevo (el orden FIFO de core/lotes.js), cual
// se divide, y el antes → ahora del precio, la comision, lo que te entraria y la ganancia.
// npm run verificar lo compara con la base. Puro, sin React.

import { calcularComision, precioMinimoSinPerder } from './comision.js';
import { gruposPorPrecioLista } from './lotes.js';
import { enKekoManual } from './kekos.js';

function num(x) { var n = Number(x); return isFinite(n) ? n : 0; }

// ¿Se puede cambiar el precio de este lote? Publicado y en un keko manual. `sniper`:
// clavesSniper(kekos) de core/kekos.js (sin la lista de kekos, nunca).
export function precioEditable(l, sniper) {
  return !!l && l.estado === 'publicado' && enKekoManual(l, sniper);
}

// Los grupos de precio de unos lotes publicados (de un furni en un keko, o un solo lote):
// los de gruposPorPrecioLista, del mas barato al mas caro, cada uno con sus lotes en FIFO.
export function gruposDePrecio(lotes) {
  return gruposPorPrecioLista((lotes || []).filter(function (l) { return l && l.estado === 'publicado'; }));
}

// Lo que vale una unidad a un precio de lista: { lista (cr), comision, neto }. En lingos no
// hay comision (y la lista se lee en creditos, `precio_lista_cr`).
function porUnidad(listaCr, enLingos) {
  var com = enLingos ? 0 : calcularComision(listaCr);
  return { lista: listaCr, comision: com, neto: listaCr - com };
}

// El plan de cambiar el precio de `cantidad` unidades de un grupo a `precio` (creditos).
//   valido, error   si se puede guardar y, si no, por que (el texto de la ventana)
//   tomas           [{ lote, toma, divide }] en el orden en que los toca la base
//   antes, ahora    por unidad: { lista, comision, neto } (ahora: null si el precio no vale)
//   entraAntes, entraAhora, gananciaAntes, gananciaAhora, costo   de esas unidades
//   mismo           es el mismo precio que ya tiene (en creditos)
//   perdida, minimo con el precio nuevo alguna no cubre lo que costo; el minimo para no
//                   perder del lote mas caro que se toca
export function planCambioPrecio(grupo, cantidad, precio) {
  var g = grupo || { unidades: 0, lotes: [] };
  var q = Number(cantidad);
  var p = Number(precio);
  var r = { valido: false, error: null, tomas: [], antes: null, ahora: null, mismo: false, perdida: false, minimo: null,
    entraAntes: 0, entraAhora: null, gananciaAntes: 0, gananciaAhora: null, costo: 0 };
  r.antes = porUnidad(num(g.precio_lista_cr), g.moneda_lista === 'lingos');
  if (!(Number.isInteger(q) && q >= 1 && q <= num(g.unidades))) {
    r.error = 'La cantidad debe estar entre 1 y ' + num(g.unidades) + '.';
    return r;
  }
  var resta = q;
  (g.lotes || []).forEach(function (l) {
    if (resta <= 0) return;
    var toma = Math.min(num(l.cantidad), resta);
    r.tomas.push({ lote: l, toma: toma, divide: toma < num(l.cantidad) });
    resta -= toma;
  });
  r.costo = r.tomas.reduce(function (s, t) { return s + num(t.lote.precio_compra_cr) * t.toma; }, 0);
  r.entraAntes = r.antes.neto * q;
  r.gananciaAntes = r.entraAntes - r.costo;
  var masCaro = r.tomas.reduce(function (m, t) { return m === null || num(t.lote.precio_compra_cr) > m ? num(t.lote.precio_compra_cr) : m; }, null);
  r.minimo = masCaro === null ? null : precioMinimoSinPerder(masCaro);
  if (!(Number.isInteger(p) && p >= 1)) {
    r.error = 'Escribe el precio de lista en créditos (un número entero mayor que 0).';
    return r;
  }
  r.ahora = porUnidad(p, false);
  r.entraAhora = r.ahora.neto * q;
  r.gananciaAhora = r.entraAhora - r.costo;
  r.perdida = r.tomas.some(function (t) { return r.ahora.neto < num(t.lote.precio_compra_cr); });
  r.mismo = g.moneda_lista !== 'lingos' && p === num(g.precio_lista);
  if (r.mismo) {
    r.error = 'Es el mismo precio que ya tiene: escribe otro para guardar.';
    return r;
  }
  r.valido = true;
  return r;
}
