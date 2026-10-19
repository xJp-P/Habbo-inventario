// public/js/modales/CambiarPrecioModal.js — cambiar el precio de lista de lo publicado en un
// keko manual (v2.1.0, migracion 20261018000000).
//
// Maqueta aprobada por el dueño el 19-10-2026 (decisiones 1A a 6A). Se abre con el lapiz del
// precio (Mercadillo e Inventario › Publicado) o con «Cambiar precio» del detalle de la fila,
// solo en un keko manual: en uno con Sniper el precio lo lleva el Sniper y la base se niega.
// Con varios precios se elige cual (chips, como «Retirar») y cuantas unidades; si son menos
// que las de un lote, el mas antiguo se divide. El precio nuevo va en creditos (el Mercadillo
// de Habbo vende en creditos), con «Ingresar precio neto» como en Publicar. Bajo el precio, una
// linea con su equivalente en L y lo que te entra (sin la caja de Publicar: repetia el antes →
// ahora, decision del dueño); despues, el antes → ahora en cr y L. Todo sale de core/precio.js,
// el plan exacto de cambiar_precio_lista.
//   furni, keko (nombre), lotes (lo publicado de ese furni en ese keko) o lote (uno solo), tasa
//   onClose, onGuardado(r, mensaje)

import { h, useState } from '../core/react.js';
import { API } from '../core/api.js';
import { _submitGuard } from '../core/ui.js';
import { leerNumero, fmtCr, fmtLg } from '../core/format.js';
import { Modal, Fld, NombreFurni } from '../componentes/base.js';
import { Ico } from '../componentes/iconos.js';
import { calcularPrecioLista } from '../core/comision.js';
import { etiquetaLote } from '../core/lotes.js';
import { gruposDePrecio, planCambioPrecio } from '../core/precio.js';

var NF_L = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
var NETO_MAXIMO = 192080;

function textoLista(g) { return g.moneda_lista === 'lingos' ? fmtLg(g.precio_lista) + ' L' : fmtCr(g.precio_lista) + ' cr'; }
function conSigno(n) { return (n > 0 ? '+' : n < 0 ? '−' : '') + fmtCr(Math.abs(n)); }
function texto(n) { return String(n).replace('.', ','); }

export function CambiarPrecioModal(props) {
  var furni = props.furni || {};
  var unLote = props.lote || null;
  var tasa = Number(props.tasa) > 0 ? Number(props.tasa) : 50;
  var grupos = gruposDePrecio(unLote ? [unLote] : props.lotes || []);
  var sG = useState(0); var iGrupo = sG[0]; var setIGrupo = sG[1];
  var g = grupos[iGrupo] || grupos[0];
  var sQ = useState(String(g ? g.unidades : 1)); var cant = sQ[0]; var setCant = sQ[1];
  var sP = useState(g ? String(g.precio_lista_cr) : ''); var precio = sP[0]; var setPrecio = sP[1];
  var sNeto = useState(false); var modoNeto = sNeto[0]; var setModoNeto = sNeto[1];
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];

  if (!g) {
    return h(Modal, { titulo: 'Cambiar el precio de lista', onClose: props.onClose },
      h('div', { className: 'aviso' }, 'Ya no hay nada publicado de ' + (furni.nombre || 'este furni') + ' en ' + props.keko + '.'),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end' } }, h('button', { className: 'btn', onClick: props.onClose }, 'Cerrar')));
  }

  var L = function (cr) { return NF_L.format(cr / tasa); };
  var dobleCr = function (cr, signo) {
    return [h('span', { key: 'c', className: 'mono' }, (signo ? conSigno(cr) : fmtCr(cr)) + ' cr'),
      h('span', { key: 'l', className: 'cp-l' }, (signo && cr ? (cr > 0 ? '+' : '−') : '') + NF_L.format(Math.abs(cr) / tasa) + ' L')];
  };
  var q = leerNumero(cant);
  var entrada = leerNumero(precio);
  var entradaValida = entrada !== null && !isNaN(entrada) && entrada >= 1;
  // Con «neto», el precio de lista es el menor que deja ese neto (null: ninguno lo deja).
  var p = !entradaValida ? NaN : modoNeto ? calcularPrecioLista(entrada) : entrada;
  var sinPrecioParaNeto = modoNeto && entradaValida && p === null;
  var plan = planCambioPrecio(g, q, p === null ? NaN : p);

  function elegirGrupo(i) { setIGrupo(i); setCant(String(grupos[i].unidades)); if (!modoNeto) setPrecio(String(grupos[i].precio_lista_cr)); }
  function cambiarCant(d) { var n = (Number.isInteger(q) ? q : 1) + d; setCant(String(Math.max(1, Math.min(g.unidades, n)))); }
  // Al cambiar de modo, el numero escrito se convierte para no perder lo que se veia.
  function cambiarModo(neto) {
    if (plan.ahora) setPrecio(texto(neto ? plan.ahora.neto : plan.ahora.lista));
    setModoNeto(neto);
  }

  function guardar() {
    if (!plan.valido) return;
    _submitGuard(enviando, setEnviando, function () {
      var cuerpo = { precio: plan.ahora.lista, cantidad: q, precio_lista: g.precio_lista, moneda_lista: g.moneda_lista };
      var ruta = unLote ? '/api/compras/' + unLote.id + '/precio' : '/api/furnis/' + furni.id + '/precio';
      if (!unLote) cuerpo.keko = props.keko;
      return API.post(ruta, cuerpo).then(function (r) {
        if (!r) return;
        var divididos = (r.lotes || []).filter(function (x) { return x.dividido_de; });
        props.onGuardado(r, furni.nombre + ': ' + r.cantidad + ' und ahora a ' + fmtCr(plan.ahora.lista) + ' cr en ' + props.keko
          + (divididos.length ? ' · el lote Nº ' + divididos[0].dividido_de + ' se dividió' : ''));
      });
    });
  }

  var total = grupos.reduce(function (s, x) { return s + x.unidades; }, 0);
  var sub = unLote
    ? 'Lote ' + etiquetaLote(unLote) + ' · ' + unLote.cantidad + (unLote.cantidad === 1 ? ' und publicada en ' : ' und publicadas en ') + props.keko + ' · compra ' + fmtLg(unLote.precio_compra_cr) + ' cr c/u'
    : total + (total === 1 ? ' und publicada en ' : ' und publicadas en ') + props.keko + (grupos.length > 1 ? ' · ' + grupos.length + ' precios de lista' : ' a ' + textoLista(g));

  // Debajo del precio: su equivalente en L y lo que te entra (con «neto», el precio calculado).
  var eco = !plan.ahora ? 'Por unidad, en créditos'
    : modoNeto ? h('span', null, 'Precio de lista calculado: ', h('b', { className: 'mono' }, fmtCr(plan.ahora.lista) + ' cr'), ' ', h('span', { className: 'cp-lg' }, L(plan.ahora.lista) + ' L'), ' · comisión ' + fmtCr(plan.ahora.comision) + ' cr')
    : h('span', null, h('span', { className: 'cp-lg' }, L(plan.ahora.lista) + ' L'), ' · al venderse te entran ', h('b', { className: 'mono pos' }, fmtCr(plan.ahora.neto) + ' cr'), ' (comisión ' + fmtCr(plan.ahora.comision) + ' cr)');

  var detalle = null;
  if (sinPrecioParaNeto) {
    detalle = h('div', { className: 'aviso aviso-rojo' }, 'Ningún precio de lista deja ese neto: lo máximo que puede entrar por unidad es ' + fmtCr(NETO_MAXIMO) + ' cr.');
  } else if (plan.error && !plan.mismo) {
    detalle = h('div', { className: 'aviso aviso-rojo' }, plan.error);
  } else if (plan.ahora) {
    var dif = plan.gananciaAhora - plan.gananciaAntes;
    var fila = function (nombre, antes, ahora, clase, extra) {
      return h('tr', null, h('td', null, nombre), h('td', { className: 'antes' }, antes), h('td', { className: 'flecha' }, '→'), h('td', { className: clase || '' }, ahora, extra || null));
    };
    var partes = plan.tomas.map(function (t) {
      return t.divide ? [t.toma + ' de las ' + t.lote.cantidad + ' und del lote Nº ' + t.lote.id + ', ', h('b', { key: 'd' }, 'que se divide')]
        : ['el lote Nº ' + t.lote.id + ' (' + t.toma + ' und)'];
    });
    detalle = [
      h('table', { key: 't', className: 'cp-tabla' },
        h('thead', null, h('tr', null, h('th', null), h('th', null, 'Antes'), h('th', null), h('th', null, 'Ahora'))),
        h('tbody', null,
          fila('Precio de lista c/u', g.moneda_lista === 'lingos' ? [h('span', { key: 'c', className: 'mono' }, textoLista(g)), h('span', { key: 'l', className: 'cp-l' }, '= ' + fmtCr(plan.antes.lista) + ' cr')] : dobleCr(plan.antes.lista), dobleCr(plan.ahora.lista)),
          fila('Comisión c/u', [h('span', { key: 'c', className: 'mono' }, fmtCr(plan.antes.comision) + ' cr'), g.moneda_lista === 'lingos' ? h('span', { key: 'l', className: 'cp-l' }, 'en lingos no hay') : null],
            h('span', { className: 'mono' }, fmtCr(plan.ahora.comision) + ' cr')),
          fila('Te entraría (' + q + ' und)', dobleCr(plan.entraAntes), dobleCr(plan.entraAhora)),
          fila('Ganancia esperada (' + q + ' und)', dobleCr(plan.gananciaAntes, true), dobleCr(plan.gananciaAhora, true), plan.gananciaAhora > 0 ? 'pos' : plan.gananciaAhora < 0 ? 'neg' : '',
            dif && !plan.mismo ? h('span', { className: 'cp-delta ' + (dif > 0 ? 'sube' : 'baja') }, (dif > 0 ? '▲ ' : '▼ ') + conSigno(dif) + ' cr') : null))),
      plan.mismo
        ? h('div', { key: 'm', className: 'aviso' }, plan.error)
        : h('div', { key: 'a', className: 'aviso' },
            h('div', null, q === 1 ? 'Cambia ' : 'Cambian ', h('b', { className: 'mono' }, q), ' und a ', h('b', { className: 'mono' }, fmtCr(plan.ahora.lista) + ' cr'), ': ',
              partes.reduce(function (acc, x, i) { return acc.concat(i ? [' y '] : [], x); }, []),
              q < g.unidades ? (g.unidades - q === 1 ? '. Queda 1 und' : '. Quedan ' + (g.unidades - q) + ' und') + ' a ' + textoLista(g) : '', '.'),
            h('div', { className: 'suave', style: { marginTop: 6, fontSize: 12 } },
              (plan.tomas.length > 1 || q < g.unidades ? 'Van primero las publicadas hace más tiempo. ' : '') + 'La fecha de publicación no cambia.')),
      plan.perdida && !plan.mismo
        ? h('div', { key: 'p', className: 'neg', style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 } }, h(Ico, { name: 'alert', size: 14 }),
            'A ' + fmtCr(plan.ahora.lista) + ' cr no cubre lo que costó' + (plan.minimo !== null ? ': el mínimo para no perder es ' + fmtCr(plan.minimo) + ' cr.' : '.'))
        : null,
    ];
  }

  return h(Modal, { titulo: h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } }, h(Ico, { name: 'edit', size: 16, color: 'var(--purple)' }), 'Cambiar el precio de lista'),
      ancho: 520, onClose: props.onClose },
    h(NombreFurni, { furni: unLote ? Object.assign({}, furni, { numero_ltd: unLote.numero_ltd }) : furni, sub: sub }),
    grupos.length > 1 ? h(Fld, { label: '¿Las de qué precio de lista?' },
      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, grupos.map(function (x, i) {
        return h('button', { key: i, className: 'chip' + (i === iGrupo ? ' activo morado' : ''), onClick: function () { elegirGrupo(i); } },
          textoLista(x), h('span', { className: 'mono' }, x.unidades + ' und'));
      }))) : null,
    g.unidades > 1 ? h(Fld, { label: '¿Cuántas cambiaste de precio?' },
      h('div', { style: { display: 'flex', gap: 6 } },
        h('button', { className: 'btn', onClick: function () { cambiarCant(-1); } }, '−'),
        h('input', { className: 'inp inp-num', style: { width: 80, textAlign: 'center' }, value: cant, inputMode: 'numeric',
          onChange: function (e) { setCant(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter') guardar(); } }),
        h('button', { className: 'btn', onClick: function () { cambiarCant(1); } }, '+'),
        h('button', { className: 'btn', onClick: function () { setCant(String(g.unidades)); } }, 'Todas (' + g.unidades + ')'))) : null,
    h(Fld, { label: modoNeto ? 'Neto que quieres recibir (créditos, por unidad)' : 'Precio de lista nuevo (créditos, por unidad)' },
      h('input', { className: 'inp inp-num', value: precio, placeholder: '0', inputMode: 'numeric', autoFocus: true, autoComplete: 'off',
        onFocus: function (e) { e.target.select(); },
        onChange: function (e) { setPrecio(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter') guardar(); } }),
      h('div', { className: 'cp-eco' }, eco),
      h('label', { className: 'check', style: { marginTop: 8 } },
        h('input', { type: 'checkbox', checked: modoNeto, onChange: function (e) { cambiarModo(e.target.checked); } }),
        'Ingresar precio neto (lo que quiero que me entre); la app calcula el precio de lista'),
      g.moneda_lista === 'lingos' ? h('div', { className: 'cp-nota' }, h(Ico, { name: 'alert', size: 12 }),
        'Este precio estaba en lingos (vino del Excel). El Mercadillo de Habbo vende en créditos: el nuevo queda en cr.') : null),
    detalle,
    h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 } },
      h('button', { className: 'btn', onClick: props.onClose }, 'Cancelar'),
      h('button', { className: 'btn btn-verde', onClick: guardar, disabled: enviando || !plan.valido }, h(Ico, { name: 'check', size: 14 }), 'Guardar precio')));
}
