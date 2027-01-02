// public/js/core/columnas.js — las columnas de Mercadillo, Inventario e Historial, en un solo
// sitio (enero de 2027): los mismos nombres, el mismo orden y los mismos cortes por ancho.
//
// El glosario:
//   - «c/u» es por unidad y «total», la fila entera.
//   - «Costo» es lo que pagaste; «Lista» y «Venta», el precio del comprador (publicado o vendido).
//   - «Entró» es lo que recibiste, ya sin la comision; «Entraría», lo que recibirias si se vende.
//   - Asi cada fila cuadra: lo que entra − Costo total = Ganancia.
//
// Con poco ancho ninguna tabla se desliza de lado: se van columnas, por escalones (CORTES), y lo
// que sale de la fila lo dice su detalle (ocultasDe). Primero se van las c/u, porque su total queda
// al lado. El ultimo escalon es el de la ventana mas angosta (1000 px): solo lo de ANGOSTAS.
// Funciones puras, sin React: las prueba scripts/verificar.js.

import { anchoMinimo } from './anchos.js';
import { DIAS_CADUCIDAD } from './caducidad.js';

// El titulo y su ayuda (el globo).
var NOMBRES = {
  num: ['Nº'], hora: ['Hora'], fecha: ['Fecha venta'], furni: ['Furni'], keko: ['Keko'], cant: ['Cant.'],
  cu: ['Costo c/u', 'Lo que pagaste por cada una'],
  costo: ['Costo total', 'Lo que pagaste por todas'],
  lista: ['Lista c/u', 'El precio de lista: lo que paga el comprador por cada una'],
  entraria: ['Entraría total', 'Lo que recibirías por todas, ya sin la comisión'],
  esperada: ['Ganancia esp.', 'Lo que ganarías por todas: Entraría total − Costo total'],
  esperada_corta: ['Gan. esp.', 'Lo que ganarías por todas, ya sin la comisión'],
  venta: ['Venta c/u', 'Lo que pagó el comprador por cada una'],
  entro: ['Entró total', 'Lo que recibiste por todas, ya sin la comisión'],
  gan: ['Ganancia', 'Lo que ganaste con todas: Entró total − Costo total'],
  roi: ['% ROI', 'La ganancia sobre lo que costó'],
  publicador: ['Publicado por'], vendedor: ['Vendido por'],
  cad: ['Caducidad', 'Cuánto le queda a la oferta (en el mercadillo duran ' + DIAS_CADUCIDAD + ' días)'],
  mano: ['Días en mano', 'Cuánto lleva contigo desde que lo compraste'],
  motivo: ['Por qué no se asignó'], bot: [''],
};

// [clave, ancho en px (null: Furni, que se queda con el resto), nombre si no es el de la clave].
var TABLAS = {
  mercadillo: [['furni', null], ['cant', 50], ['cu', 104], ['costo', 92], ['lista', 130], ['entraria', 108], ['gan', 102, 'esperada'], ['roi', 74],
    ['por', 108, 'publicador'], ['cad', 104], ['bot', 188]],
  comprado: [['num', 62], ['furni', null], ['cant', 50], ['cu', 104], ['costo', 92], ['mano', 104], ['bot', 206]],
  publicado: [['num', 62], ['furni', null], ['cant', 50], ['cu', 104], ['costo', 92], ['lista', 130], ['entraria', 108], ['gan', 102, 'esperada'], ['roi', 74],
    ['cad', 104], ['bot', 196]],
  vendido: [['num', 62], ['furni', null], ['cant', 50], ['cu', 104], ['costo', 92], ['venta', 104], ['entro', 92], ['gan', 82], ['roi', 74],
    ['fecha', 108], ['por', 96, 'vendedor'], ['bot', 58]],
  por_asignar: [['fecha', 112], ['furni', null], ['keko', 156], ['venta', 88], ['entro', 98], ['motivo', 232], ['bot', 256]],
  historial: [['hora', 66], ['furni', null], ['keko', 156], ['cant', 50], ['cu', 84], ['costo', 92], ['venta', 84], ['entro', 92], ['gan', 82], ['roi', 74],
    ['por', 104, 'vendedor']],
};
// Lo que sale en cada escalon antes del ultimo (cada uno, completo).
var CORTES = {
  mercadillo: [['cu'], ['cu', 'roi', 'por']],
  comprado: [],
  publicado: [['cu'], ['cu', 'roi']],
  vendido: [['cu', 'venta']],
  por_asignar: [],
  historial: [['cu', 'venta']],
};
// Las que quedan en el ultimo escalon, con su ancho (Furni, siempre). En Mercadillo y Publicado el
// costo va bajo el nombre; en Vendido e Historial, quien la vendio es el color del punto; en «Por
// asignar», el motivo y los botones bajan a una segunda linea.
var ANGOSTAS = {
  mercadillo: { cant: 50, lista: 116, gan: 80, cad: 104, bot: 166 },
  comprado: { num: 60, cant: 50, costo: 90, mano: 100, bot: 166 },
  publicado: { num: 60, cant: 50, lista: 116, gan: 80, cad: 104, bot: 142 },
  vendido: { num: 60, cant: 50, costo: 90, entro: 92, gan: 78, fecha: 120, bot: 44 },
  por_asignar: { fecha: 112, keko: 156, venta: 84, entro: 96 },
  historial: { hora: 72, cant: 50, costo: 90, entro: 92, gan: 78, roi: 70 },
};

function columna(clave, ancho, nombre) {
  var n = NOMBRES[nombre || clave];
  return { clave: clave, titulo: n[0], ancho: ancho, ayuda: n[1] || null };
}

// El escalon de la ventana mas angosta.
export function ultimoEscalon(tabla) { return CORTES[tabla].length + 1; }

// Las columnas que se ven en un escalon (0: todas). manual: el bloque de un keko manual en el
// Mercadillo; la app no sigue su caducidad y ese sitio lo toma «Publicado por».
export function columnasDe(tabla, escalon, manual) {
  var poca = escalon >= ultimoEscalon(tabla), quedan = ANGOSTAS[tabla];
  var fuera = escalon && !poca ? CORTES[tabla][escalon - 1] : [];
  var cols = TABLAS[tabla].filter(function (c) { return poca ? c[0] === 'furni' || quedan[c[0]] : fuera.indexOf(c[0]) === -1; })
    .map(function (c) { return columna(c[0], poca && c[0] !== 'furni' ? quedan[c[0]] : c[1], poca && c[2] === 'esperada' ? 'esperada_corta' : c[2]); });
  if (!manual) return cols;
  var cad = cols.find(function (c) { return c.clave === 'cad'; });
  var por = cols.find(function (c) { return c.clave === 'por'; });
  if (!por) return cols.map(function (c) { return c === cad ? columna('por', cad.ancho, 'publicador') : c; });
  por.ancho += cad.ancho;
  return cols.filter(function (c) { return c !== cad; });
}

// El Historial ordenado por dinero no va por dias: su primera columna dice el dia y la hora.
export function conFecha(cols, poca) {
  return cols.map(function (c) { return c.clave === 'hora' ? columna('hora', poca ? 124 : 112, 'fecha') : c; });
}

export function anchosDe(cols) { return cols.map(function (c) { return c.ancho; }); }

// Lo que necesita cada escalon menos el ultimo: con eso decide la vista (anchos.js, escalonDe).
export function minimosDe(tabla) {
  return [[]].concat(CORTES[tabla]).map(function (_, i) { return anchoMinimo(anchosDe(columnasDe(tabla, i))); });
}

// Las columnas de la tabla que no se ven: clave -> true. Las dice el detalle.
export function ocultasDe(tabla, cols) {
  var o = {};
  TABLAS[tabla].forEach(function (c) { if (!cols.some(function (x) { return x.clave === c[0]; })) o[c[0]] = true; });
  return o;
}

// La clase de una celda: los numeros a la derecha; lo que es por unidad, en gris (cu), y los
// totales, en blanco (total). Se distinguen sin leer el titulo.
var CLASES = { cant: 'r mono', roi: 'r mono', cu: 'r mono cu', lista: 'r mono cu', venta: 'r mono cu',
  costo: 'r mono total', entraria: 'r mono total', entro: 'r mono total', gan: 'r mono total', bot: 'r' };
export function claseDe(clave) { return CLASES[clave] || ''; }
export function aLaDerecha(clave) { return !!CLASES[clave]; }
