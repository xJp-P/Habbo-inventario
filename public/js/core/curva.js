// public/js/core/curva.js — la curva de la ganancia realizada del Resumen («El titular», maqueta
// aprobada el 30-12-2026). Puro, sin React ni red: npm run verificar lo prueba.
//
//   - acumulada: los tramos de la serie del Historial (dia, semana o mes) con lo que llevabas al
//     final de cada uno. El ultimo es SIEMPRE la cifra grande: lo vendido sin dia (lo del Excel)
//     no cae en ningun tramo y va de entrada.
//   - Cada tramo sabe nombrarse: «Hasta el 15 nov» / «Hasta hoy», «Esa semana» / «Ese día»…
//   - trazo: la linea suavizada sin inventar picos (interpolacion monotona).
//   - pasoEje, marcasEje: los numeros y las fechas de los ejes.

import { diaCorto, hoyDe } from './historial.js';

function num(x) { var n = Number(x); return isFinite(n) ? n : 0; }

var NOMBRES = { dia: ['Ese día', 'Hoy'], semana: ['Esa semana', 'Esta semana'], mes: ['Ese mes', 'Este mes'] };

// serie: la de core/historial.js (serieDiaria); total: la ganancia realizada del periodo.
export function acumulada(serie, total, ahora) {
  var puntos = serie && Array.isArray(serie.puntos) ? serie.puntos : [];
  var hoy = hoyDe(ahora);
  var nombres = NOMBRES[serie && serie.por] || NOMBRES.dia;
  var ac = num(total) - puntos.reduce(function (s, p) { return s + num(p.ganancia); }, 0);
  if (Math.abs(ac) < 0.005) ac = 0;
  var inicio = ac;
  return { por: (serie && serie.por) || 'dia', inicio: inicio, puntos: puntos.map(function (p) {
    ac += num(p.ganancia);
    var actual = p.desde <= hoy && hoy <= p.hasta;
    return { clave: p.clave, desde: p.desde, hasta: p.hasta, ganancia: num(p.ganancia), ventas: num(p.ventas), porAsignar: num(p.porAsignar), acumulado: ac,
      hastaTexto: p.hasta === hoy ? 'Hasta hoy' : 'Hasta el ' + diaCorto(p.hasta, ahora), tramo: nombres[actual ? 1 : 0] };
  }) };
}

// El dibujo de la linea por esos puntos [x, y]: curvas que no pasan por encima ni por debajo de
// los datos (si un tramo es plano, la linea es plana).
export function trazo(pts) {
  var n = pts.length;
  if (!n) return '';
  if (n === 1) return 'M' + pts[0].join(' ');
  var d = [], m = [], i;
  for (i = 0; i < n - 1; i++) d[i] = (pts[i + 1][1] - pts[i][1]) / ((pts[i + 1][0] - pts[i][0]) || 1);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]);
  var s = 'M' + pts[0].map(corta).join(' ');
  for (i = 0; i < n - 1; i++) {
    var h = (pts[i + 1][0] - pts[i][0]) / 3;
    s += 'C' + [pts[i][0] + h, pts[i][1] + m[i] * h, pts[i + 1][0] - h, pts[i + 1][1] - m[i + 1] * h, pts[i + 1][0], pts[i + 1][1]].map(corta).join(' ');
  }
  return s;
}
function corta(v) { return Number(v.toFixed(1)); }

// Cada cuanto va una linea del eje: 1, 2, 2,5 o 5 por una potencia de 10, y como mucho 3 lineas.
// max viene en la unidad que se muestra (c o L).
export function pasoEje(max) {
  if (!(max > 0)) return 0;
  var base = Math.pow(10, Math.floor(Math.log10(max)));
  return [0.25, 0.5, 1, 2, 2.5, 5, 10].map(function (x) { return x * base; }).filter(function (p) { return max / p < 4; })[0];
}

// Las fechas del eje: { i, texto }. La primera es el dia en que empieza; «hoy» lo pone la vista.
export function marcasEje(puntos, por, ahora) {
  var n = puntos.length;
  if (!n) return [];
  var r = [{ i: 0, texto: diaCorto(puntos[0].desde, ahora) }];
  if (por === 'dia') {
    var cuantas = Math.min(4, n - 1);
    for (var k = 1; k < cuantas; k++) { var q = Math.round(k * (n - 1) / cuantas); r.push({ i: q, texto: diaCorto(puntos[q].desde, ahora) }); }
    return r;
  }
  // Semanas y meses: el nombre del mes donde empieza (con muchos meses, uno de cada tantos).
  var meses = [];
  for (var j = 1; j < n - 1; j++) if (puntos[j].clave.slice(0, 7) !== puntos[j - 1].clave.slice(0, 7)) meses.push(j);
  var salto = Math.max(1, Math.ceil(meses.length / 12));
  meses.forEach(function (x, y) { if (y % salto === 0) r.push({ i: x, texto: diaCorto(puntos[x].clave.slice(0, 8) + '01', ahora).replace(/^1 /, '') }); });
  return r;
}
