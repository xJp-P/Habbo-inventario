// public/js/core/inventario.js — lo que dice cada pestaña del Inventario (30-12-2026).
//
// Lo que cuenta cada parte de la vista (sus columnas, en core/columnas.js): el detalle de un lote, el
// aviso de lo caducado, cuanto llevan contigo los lotes de un furni y los totales que salen al
// pasar por una pestaña. Puro (sin React ni pagina): lo carga npm run verificar.
//
// La regla del detalle es la del Mercadillo y la del Historial: solo lo que la fila no dice.

import { fmtCr, fmtLg, fmtRoi } from './format.js';
import { claveKeko } from './kekos.js';
import { ingresoNeto } from './comision.js';
import { diasEnMano } from './tablero.js';
import { filasHistorial, detalleVenta, diaCorto, diaYHora } from './historial.js';

function num(x) { var n = Number(x); return isFinite(n) ? n : 0; }
function sumar(lotes, campo) { return lotes.reduce(function (s, l) { return s + num(l[campo]); }, 0); }

export var ORIGEN_LOTE = { excel: 'del Excel', manual: 'a mano', sniper: 'del Sniper' };

// El detalle de un lote: una lista de { clave, titulo, cr | texto, nota, ayuda }. El numero LTD y
// los enlaces los pone la vista. sniper: el nombre del Sniper de su keko, si tiene. ocultas: las
// columnas que no caben a este ancho.
export function detalleLote(l, sniper, ocultas) {
  var varias = l.cantidad > 1, fuera = ocultas || {};
  var datos = [];
  if (fuera.cu && varias) datos.push({ clave: 'cu', titulo: 'Costo c/u', cr: l.precio_compra_cr });
  if (l.estado === 'publicado') {
    var neto = ingresoNeto(l.precio_venta_cr, l.moneda_precio);
    if (fuera.entraria) datos.push({ clave: 'entraria', titulo: 'Entraría total', cr: neto * l.cantidad, nota: varias ? fmtLg(neto) + ' c/u' : null });
    datos.push(l.comision_cr ? { clave: 'comision', titulo: 'Comisión', cr: l.comision_cr * l.cantidad, nota: varias ? fmtCr(l.comision_cr) + ' c/u' : null }
      : { clave: 'comision', titulo: 'Comisión', texto: 'Sin comisión' });
    if (fuera.roi) datos.push({ clave: 'roi', titulo: '% ROI', texto: fmtRoi(l.margen) });
    datos.push({ clave: 'publicado', titulo: 'Publicado', texto: l.publicado_en ? diaYHora(Date.parse(l.publicado_en)) : 'sin fecha',
      nota: l.publicado_por === 'manual' ? 'por ti' : 'por el Sniper' });
  }
  if (l.estado === 'vendido') {
    // Los mismos datos que el Historial, sin el numero de lote (esta en la fila).
    detalleVenta(filasHistorial([l], [], [])[0], sniper, { venta: fuera.venta }).forEach(function (d) { if (d.clave !== 'lote') datos.push(d); });
    if (fuera.roi) datos.splice(datos.length - 1, 0, { clave: 'roi', titulo: '% ROI', texto: fmtRoi(l.margen) });
  }
  datos.push({ clave: 'comprado', titulo: 'Comprado', texto: l.fecha_compra ? diaCorto(l.fecha_compra) : 'sin fecha',
    nota: (ORIGEN_LOTE[l.fuente] || l.fuente || '') + (l.instancia && l.estado !== 'vendido' ? ' · ' + l.instancia : '') });
  if (l.origen_id) datos.push({ clave: 'viene', titulo: 'Viene del lote', texto: 'Nº ' + l.origen_id, ayuda: 'Se separó de ese lote al publicar o vender una parte' });
  return datos;
}

// El aviso de las ofertas caducadas (en una linea): cuantas, donde y que pasa con ellas. En un
// keko con Sniper vuelven solas; lo que esta sin keko se retira a mano. null si no hay.
export function avisoCaducadas(lotes) {
  if (!lotes || !lotes.length) return null;
  var n = sumar(lotes, 'cantidad'), una = n === 1;
  var kekos = [], vistos = {}, sueltas = false;
  lotes.forEach(function (l) {
    var c = claveKeko(l.keko);
    if (!c) { sueltas = true; return; }
    if (!vistos[c]) { vistos[c] = true; kekos.push(String(l.keko).trim()); }
  });
  var donde = kekos.length ? 'en ' + kekos.join(', ') : '';
  return {
    texto: fmtCr(n) + (una ? ' unidad caducada' : ' unidades caducadas'),
    nota: !kekos.length ? 'sin keko · ' + (una ? 'retírala' : 'retíralas') + ' aquí'
      : sueltas ? donde + ' y sin keko · las de un Sniper vuelven solas a Comprado; las otras, retíralas aquí'
      : donde + (una ? ' · vuelve sola a Comprado cuando el Sniper la vea' : ' · vuelven solas a Comprado cuando el Sniper las vea'),
  };
}

// «En mano» de un furni con varios lotes: los dias del mas antiguo y del mas nuevo (sin lo que
// falta por revisar ni lo que no tiene fecha). null si ninguno dice nada.
export function diasDeGrupo(lotes, ahora) {
  var dias = (lotes || []).filter(function (l) { return !l.pendiente; }).map(function (l) { return diasEnMano(l, ahora); })
    .filter(function (d) { return d !== null; });
  return dias.length ? { viejo: Math.max.apply(null, dias), nuevo: Math.min.apply(null, dias) } : null;
}
export function textoDias(n) { return n === 0 ? 'hoy' : n === 1 ? '1 día' : fmtCr(n) + ' días'; }

// Lo que hay en una pestaña, para su globo: unidades y dinero (el costo de lo que tienes en mano;
// la ganancia de lo publicado y de lo vendido).
export function totalPestana(compras, estado) {
  var lotes = (compras || []).filter(function (l) { return l.estado === estado; });
  return { unidades: sumar(lotes, 'cantidad'), dinero: sumar(lotes, estado === 'comprado' ? 'costo_total_cr' : 'ganancia_cr'),
    verbo: estado === 'comprado' ? 'te costaron' : estado === 'publicado' ? 'ganarías' : 'ganaste' };
}
