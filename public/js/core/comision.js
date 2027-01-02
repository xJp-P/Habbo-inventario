// public/js/core/comision.js — comisión del mercadillo de Habbo.es.
//
// Vender a un precio p en el mercadillo cobra ⌈(p² + 16000·p) / 800000⌉ créditos. Se
// calcula con división entera para no arrastrar errores de coma flotante (0,02) y dar
// exactamente lo que cobra el juego:
//     2 cr -> 1 de comisión · 150 -> 4 · 2.500 -> 58 · 99.999 -> 14.500
//
// Solo aplica a precios en créditos (el mercadillo cobra en créditos); lo que se vende
// en lingos es un intercambio directo y no paga comisión.
//
// La base de datos usa la misma fórmula (supabase/migrations/20260929000000_precio_lista_y_comision.sql,
// función comision_mercadillo) y `npm run verificar` comprueba que ambas coinciden.
// Este archivo también lo cargan las pruebas en Node (public/js/package.json lo marca
// como módulo ES).

import { fmtCr } from './format.js';

export function calcularComision(precioLista) {
  var p = Number(precioLista);
  return Math.floor((p * (p + 16000) + 799999) / 800000);
}

export function calcularGananciaNeta(precioLista, costo) {
  const p = Number(precioLista);
  // Truco de enteros para ⌈(p² + 16000p) / 800000⌉
  const comision = Math.floor((p * (p + 16000) + 799999) / 800000);
  const ingresoNeto = p - comision;
  return ingresoNeto - costo;
}

// Lo que recibes por unidad: el precio menos la comisión (sin comisión en lingos).
export function ingresoNeto(precio, moneda) {
  var p = Number(precio);
  return moneda === 'lingos' ? p : p - calcularComision(p);
}

// Menor precio entero en créditos cuyo neto cubre el costo. Parte de la raíz de
// p − (p² + 16000p)/800000 = costo y sube hasta el primer entero que alcanza. null si
// ningún precio lo cubre (el neto máximo es ~192.080).
export function precioMinimoSinPerder(costo) {
  if (costo === null || costo === undefined || isNaN(costo)) return null;
  var c = Number(costo);
  if (c <= 0) return 0;
  var disc = 784000 * 784000 - 3200000 * c;
  if (disc < 0) return null;
  var p = Math.max(0, Math.floor((784000 - Math.sqrt(disc)) / 2) - 1);
  while (p - calcularComision(p) < c) {
    p++;
    if (p > 392000) return null;
  }
  return p;
}

// Al reves: el precio de lista (lo que paga el comprador) para que te entre `neto`. Es el
// MENOR precio entero cuyo neto llega a esa cifra; como el neto sube de a 0 o 1 credito,
// con un neto entero da exacto (146 -> 150, 2.442 -> 2.500, 85.499 -> 99.999). null si
// ningun precio lo alcanza.
export function calcularPrecioLista(neto) {
  return precioMinimoSinPerder(neto);
}

// Lo PUBLICADO de un furni (vista Mercadillo; lo unico con ganancia esperada): suma solo
// sus lotes 'publicado', cada uno a su precio de lista menos la comision (sin comision si
// la lista es en lingos). Devuelve
// unidades, costo, venta bruta y neta, comision, ganancia neta, costo promedio, rango de
// precios de lista y cuantas unidades publico el Sniper y cuantas tu.
export function resumenPublicado(lotes) {
  var r = { unidades: 0, costo: 0, bruto: 0, neto: 0, comision: 0, ganancia: 0, costoPromedio: null,
    listaMin: null, listaMax: null, sniper: 0, manual: 0, ltds: [] };
  for (var i = 0; i < lotes.length; i++) {
    var l = lotes[i];
    if (l.estado !== 'publicado') continue;
    var p = Number(l.precio_lista_cr);
    var com = l.moneda_lista === 'lingos' ? 0 : calcularComision(p);
    r.unidades += l.cantidad;
    r.costo += l.precio_compra_cr * l.cantidad;
    r.bruto += p * l.cantidad;
    r.comision += com * l.cantidad;
    r.neto += (p - com) * l.cantidad;
    r.ganancia += (l.moneda_lista === 'lingos' ? p - l.precio_compra_cr : calcularGananciaNeta(p, l.precio_compra_cr)) * l.cantidad;
    r.listaMin = r.listaMin === null ? p : Math.min(r.listaMin, p);
    r.listaMax = r.listaMax === null ? p : Math.max(r.listaMax, p);
    if (l.publicado_por === 'manual') r.manual += l.cantidad; else r.sniper += l.cantidad;
    if (l.numero_ltd) r.ltds.push(l.numero_ltd);
  }
  if (r.unidades) r.costoPromedio = r.costo / r.unidades;
  return r;
}

// El % ROI de lo publicado (columna del Mercadillo): la ganancia esperada neta sobre lo que
// costo, la misma cuenta que el ROI del Resumen (core/tablero.js, porCobrar). null si no
// costo nada: no hay con que comparar.
export function roiPublicado(r) { return r && r.costo > 0 ? r.ganancia / r.costo : null; }

// El detalle de una fila del Mercadillo: SOLO lo que no esta ya en la fila. `r` es el
// resumenPublicado del furni en ese keko; `ocultas`, las columnas que no caben a este ancho (clave
// -> true, core/columnas.js), que se dicen aqui. Una cifra es la de todas las unidades y `cu`, la de
// cada una. `vendidos`: TODOS sus lotes ya vendidos en ese keko, no lo publicado; de ahi sale la
// «Ganancia realizada», con cuantas son (sin ninguno, no sale). El minimo va en rojo si algun lote
// esta publicado por debajo.
export function detallePublicado(r, vendidos, ocultas) {
  var minimo = precioMinimoSinPerder(r.costoPromedio), fuera = ocultas || {};
  var iguales = r.listaMin === r.listaMax;
  function cu(total) { return r.unidades > 1 ? { valor: total / r.unidades, prom: !iguales } : null; }
  var datos = [];
  if (fuera.cu && r.unidades > 1) datos.push({ clave: 'cu', titulo: 'Costo c/u', valor: r.costoPromedio });
  if (fuera.entraria) datos.push({ clave: 'entraria', titulo: 'Entraría total', valor: r.neto, cu: cu(r.neto) });
  datos.push({ clave: 'comision', titulo: 'Comisión', valor: r.comision, cu: cu(r.comision) });
  if (fuera.roi) datos.push({ clave: 'roi', titulo: '% ROI', roi: roiPublicado(r) });
  datos.push({ clave: 'minimo', titulo: 'Mínimo c/u para no perder', valor: minimo, tono: minimo !== null && r.listaMin !== null && r.listaMin < minimo ? 'neg' : '' });
  if (vendidos && vendidos.length) {
    var ganado = 0, pagada = 0, n = 0;
    vendidos.forEach(function (l) { n += l.cantidad; ganado += l.ganancia_cr || 0; pagada += (l.comision_pagada_cr || 0) * l.cantidad; });
    datos.push({ clave: 'ganado', titulo: 'Ganancia realizada', nota: fmtCr(n) + (n === 1 ? ' ya vendida' : ' ya vendidas'), valor: ganado, signo: true, tono: ganado > 0 ? 'pos' : ganado < 0 ? 'neg' : '', pagada: pagada });
  }
  return datos;
}
