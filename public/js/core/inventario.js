// public/js/core/inventario.js — lo que dice cada pestaña del Inventario (30-12-2026).
//
// Las columnas de cada pestaña y lo que cuenta cada parte de la vista: el detalle de un lote, el
// aviso de lo caducado, cuanto llevan contigo los lotes de un furni y los totales que salen al
// pasar por una pestaña. Puro (sin React ni pagina): lo carga npm run verificar.
//
// La regla del detalle es la del Mercadillo y la del Historial: solo lo que la fila no dice.

import { fmtCr, fmtLg } from './format.js';
import { claveKeko } from './kekos.js';
import { ingresoNeto } from './comision.js';
import { diasEnMano } from './tablero.js';
import { horaDe, diaDe } from './ventas.js';
import { filasHistorial, detalleVenta, diaCorto } from './historial.js';

// [clave, titulo, ancho (null = Furni), ayuda]. En vez de «Estado», que repetia el nombre de la
// pestaña en cada fila, un dato util: los dias en mano, la caducidad o cuando se vendio.
export var COLUMNAS = {
  comprado: [['num', 'Nº', 62], ['furni', 'Furni', null], ['cant', 'Cant.', 58], ['compra', 'Compra c/u', 112], ['costo', 'Costo', 100],
    ['mano', 'En mano', 124, 'Cuánto lleva contigo desde que lo compraste'], ['bot', '', 206]],
  publicado: [['num', 'Nº', 62], ['furni', 'Furni', null], ['cant', 'Cant.', 56], ['compra', 'Compra c/u', 108], ['costo', 'Costo', 86], ['precio', 'Precio de lista', 128],
    ['gan', 'Ganancia', 94, 'Ya sin la comisión del mercadillo'], ['roi', '% ROI', 80, 'La ganancia sobre lo que costó'], ['cad', 'Caducidad', 116], ['bot', '', 196]],
  vendido: [['num', 'Nº', 62], ['furni', 'Furni', null], ['cant', 'Cant.', 56], ['compra', 'Compra c/u', 108], ['costo', 'Costo', 86], ['precio', 'Entró c/u', 104, 'Lo que te entró por unidad, ya sin la comisión'],
    ['gan', 'Ganancia', 94], ['roi', '% ROI', 80, 'La ganancia sobre lo que costó'], ['vendida', 'Vendida', 124], ['origen', 'Origen', 94], ['bot', '', 58]],
};
// Con poco ancho, solo las que caben sin deslizar de lado. Lo que se va sigue a mano: en
// Publicado, el costo bajo el nombre y el % ROI en el globo de «Ganancia»; en Vendido, el costo
// en ese globo y quien la registro en el color del punto.
export var ANGOSTAS = {
  comprado: { num: 60, cant: 44, compra: 90, costo: 72, mano: 106, bot: 166 },
  publicado: { num: 62, cant: 46, precio: 110, gan: 80, cad: 104, bot: 142 },
  vendido: { num: 62, cant: 46, precio: 88, gan: 80, roi: 76, vendida: 116, bot: 44 },
};
export function columnasDe(pestana, angosta) {
  if (!angosta) return COLUMNAS[pestana];
  var a = ANGOSTAS[pestana];
  return COLUMNAS[pestana].filter(function (c) { return c[0] === 'furni' || a[c[0]]; })
    .map(function (c) { return [c[0], c[1] === 'Precio de lista' ? 'Precio lista' : c[1], c[2] === null ? null : a[c[0]], c[3]]; });
}

function num(x) { var n = Number(x); return isFinite(n) ? n : 0; }
function sumar(lotes, campo) { return lotes.reduce(function (s, l) { return s + num(l[campo]); }, 0); }

export var ORIGEN_LOTE = { excel: 'del Excel', manual: 'a mano', sniper: 'del Sniper' };

// El detalle de un lote: una lista de { clave, titulo, cr | texto, nota, ayuda }. El numero LTD y
// los enlaces los pone la vista. sniper: el nombre del Sniper de su keko, si tiene.
export function detalleLote(l, sniper) {
  var varias = l.cantidad > 1;
  var datos = [];
  if (l.estado === 'publicado') {
    var neto = ingresoNeto(l.precio_venta_cr, l.moneda_precio);
    datos.push({ clave: 'entraria', titulo: 'Te entraría', cr: neto * l.cantidad, nota: varias ? fmtLg(neto) + ' por unidad' : null });
    datos.push(l.comision_cr ? { clave: 'comision', titulo: 'Comisión', cr: l.comision_cr * l.cantidad, nota: varias ? fmtCr(l.comision_cr) + ' por unidad' : null }
      : { clave: 'comision', titulo: 'Comisión', texto: 'Sin comisión' });
    datos.push({ clave: 'publicado', titulo: 'Publicado', texto: l.publicado_en ? diaCorto(diaDe(l.publicado_en)) + ' ' + horaDe(l.publicado_en) : 'sin fecha',
      nota: l.publicado_por === 'manual' ? 'por ti' : 'por el Sniper' });
  }
  if (l.estado === 'vendido') {
    // Los mismos datos que el Historial, sin el costo ni el numero de lote (estan en la fila).
    var fila = filasHistorial([l], [], [])[0];
    detalleVenta(fila, sniper).forEach(function (d) {
      if (d.clave === 'costo' || d.clave === 'lote') return;
      datos.push(d.clave === 'comision' && d.cr !== undefined ? Object.assign({}, d, { nota: 'el comprador pagó ' + fmtLg(fila.precio) + (varias ? ' c/u' : '') }) : d);
    });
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
