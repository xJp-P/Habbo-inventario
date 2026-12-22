// public/js/componentes/AuditoriaMercadillo.js — lo que la Auditoria muestra del Mercadillo de
// un keko (v2.2.0, fase 3; maqueta aprobada el 21-12-2026).
//
//   FotosAuditoria     las dos cajas de la cabecera: «En la mano» y «En el Mercadillo», con
//                      cuando llego cada foto y sus cuentas; avisa si es vieja o incompleta
//   Cuentas            las dos cuentas de un furni: en la mano y a la venta, Habbo y app
//   CajaMercadillo     una diferencia con sus botones; dentro de la tarjeta de la mano
//                      (recuadro morado) o suelta, en la seccion «En el Mercadillo»
//   Aclarandose        lo recien movido: gris, no cuenta y no hay que hacer nada
//
// Nada se corrige solo todavia: cada boton llama a su funcion de la base, que vuelve a
// comparar antes de tocar un lote (409 si lo que ves ya cambio).

import { h, useState } from '../core/react.js';
import { fmtHace, fmtLg, leerNumero } from '../core/format.js';
import { calcularComision, ingresoNeto } from '../core/comision.js';
import { cuandoVenta } from '../core/ventas.js';
import { restante, textoTiempo } from '../core/caducidad.js';
import { tomarLotes, porPrecio, desdeCuando, porque, hayQueEsperar, textoAclarando, textoCorregir } from '../core/auditoria.js';
import { EtiquetaLtd, EtiquetaCaducada, SelectorMoneda } from './base.js';
import { Ico } from './iconos.js';

function pl(n, singular, plural) { return n === 1 ? singular : plural; }
function und(n) { return n + (n === 1 ? ' unidad' : ' unidades'); }
function cr(p) { return fmtLg(p) + ' cr'; }
function lista(l) { return l.moneda_lista === 'lingos' ? fmtLg(l.precio_lista) + ' L' : cr(l.precio_lista); }
function B(t) { return h('b', null, t); }

function Etiqueta(props) {
  return h('span', { className: 'tag ' + props.clase, style: { fontSize: 12 } }, props.icono ? h(Ico, { name: props.icono, size: 11, sw: 2.2 }) : null, props.children);
}

export function Porque(props) {
  return props.texto ? h('div', { className: 'am-porque' }, h(Ico, { name: 'alert', size: 12, sw: 2.2 }), h('span', null, props.texto)) : null;
}

// ── La cabecera ─────────────────────────────────────────────────────────────

export function FotosAuditoria(props) {
  var aud = props.aud;
  var m = aud.mercadillo;
  var vieja = !!(m && m.vieja);
  // La foto del inventario solo cambia cuando algo se mueve: es vieja si tampoco llega la otra.
  function foto(icono, color, titulo, hora, chips, extra) {
    return h('div', { className: 'am-foto' + (vieja ? ' vieja' : '') },
      h('div', { className: 'am-foto-t' }, h(Ico, { name: icono, size: 15, color: color }), titulo, h('span', { className: 'hora' + (vieja ? ' vieja' : '') }, hora)),
      h('div', { className: 'am-chips' }, chips), extra || null);
  }
  var c = m ? m.conteo : null;
  function chip(n, clase, uno, varios, icono) { return n ? h(Etiqueta, { key: uno, clase: clase, icono: icono }, n + pl(n, uno, varios)) : null; }
  return h('div', null,
    h('div', { className: 'am-fotos' },
      foto('box', 'var(--green)', 'En la mano', 'enviado ' + fmtHace(aud.recibido_en), props.chipsMano),
      m ? foto('store', 'var(--purple)', 'En el Mercadillo', 'leído ' + fmtHace(m.leida_en), [
        h(Etiqueta, { key: 'ok', clase: 'tag-verde' }, !c.ofertas ? 'nada a la venta' : c.cuadran === c.ofertas ? (c.ofertas === 1 ? 'la única cuadra' : 'las ' + c.ofertas + ' cuadran') : c.cuadran + ' de ' + c.ofertas + ' cuadran'),
        chip(c.no_estan, 'tag-morado', ' ya no está a la venta', ' ya no están a la venta'),
        chip(c.otro_precio, 'tag-ambar', ' con otro precio', ' con otro precio'),
        chip(c.otra_hora, 'tag-ambar', ' con otra hora', ' con otra hora'),
        chip(c.sin_publicar, 'tag-morado', ' sin publicar en la app', ' sin publicar en la app'),
        chip(c.sin_registrar, 'tag-azul', ' sin registrar', ' sin registrar'),
        chip(c.dudosas, 'tag-gris', ' por identificar', ' por identificar'),
        chip(c.aclarandose, 'tag-gris', ' aclarándose', ' aclarándose', 'reloj'),
        chip(c.quitadas, 'tag-gris', ' excluida', ' excluidas'),
      ], c.sin_sprite ? h('div', { className: 'am-foto-n' }, c.sin_sprite + pl(c.sin_sprite, ' publicada en la app es de un furni', ' publicadas en la app son de furnis') + ' sin identificar en el catálogo: no se ' + pl(c.sin_sprite, 'puede', 'pueden') + ' comparar.') : null)
        : h('div', { className: 'am-foto vacia' },
          h('div', { className: 'am-foto-t', style: { fontWeight: 600 } }, h(Ico, { name: 'store', size: 15 }), 'En el Mercadillo', h('span', { className: 'hora' }, 'todavía no llega')),
          h('div', { className: 'am-foto-n' }, aud.con_mercadillo === false
            ? 'Falta instalar una migración en tu Supabase (aviso ámbar de arriba). Mientras tanto, la Auditoría funciona como siempre.'
            : 'El Sniper de este keko aún no envía lo que tiene a la venta. Mientras tanto, la Auditoría funciona como siempre.'))),
    vieja ? h('div', { className: 'aviso aviso-ambar am-aviso' }, 'El Sniper de ' + aud.keko + ' lleva ' + fmtHace(m.leida_en).replace(/^hace /, '')
      + ' sin enviar nada. Esto es lo que había entonces: espera a que vuelva antes de decidir.') : null,
    m && m.errores ? h('div', { className: 'aviso aviso-ambar am-aviso' }, 'La última lectura del Mercadillo llegó incompleta (' + m.errores
      + pl(m.errores, ' oferta no se entendió', ' ofertas no se entendieron') + '). Compruébalo en Habbo antes de decidir o espera a la próxima.') : null);
}

// Lo que cambia en lo publicado, en una palabra (etiqueta de la cuenta «A la venta»).
export function otroDato(cajas) {
  var cambios = [];
  cajas.forEach(function (c) { if (c.caso === 'precio_distinto' && !c.aclarando) cambios = cambios.concat(c.correccion || []); });
  return !cambios.length ? null : cambios.every(function (y) { return y.que === 'hora'; }) ? 'otra hora' : 'otro precio';
}

// ── Las cuentas de un furni ─────────────────────────────────────────────────

export function Cuentas(props) {
  function linea(icono, texto, c, otro) {
    var dif = c.habbo - c.app;
    return [h('span', { key: texto, className: 'q' }, h(Ico, { name: icono, size: 12 }), texto),
      h('span', { key: texto + 'n' }, 'Habbo ', B(c.habbo), ' · App ', B(c.app)),
      otro ? h('span', { key: texto + 'd' }, h('span', { className: 'tag tag-ambar' }, otro))
        : dif === 0 ? h('span', { key: texto + 'd', className: 'ok' }, h(Ico, { name: 'check', size: 11, sw: 2.6 }), 'cuadra')
          : h('span', { key: texto + 'd' }, h('span', { className: 'aud-dif ' + (dif > 0 ? 'mas' : 'menos') }, (dif > 0 ? '+' : '−') + Math.abs(dif)))];
  }
  return h('div', { className: 'am-cuentas' },
    props.mano ? linea('box', 'En la mano', props.mano, props.otraMano) : null,
    props.venta ? linea('store', 'A la venta', props.venta, props.otraVenta) : null);
}

// ── Lo que se esta aclarando ────────────────────────────────────────────────

export function Aclarandose(props) {
  if (!props.lista.length) return null;
  return h('div', { className: 'am-espera' }, h(Ico, { name: 'reloj', size: 15 }),
    h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column', gap: 4 } },
      props.lista.map(function (x, i) {
        var t = textoAclarando(x);
        return h('span', { key: i }, B(props.nombreDe(x)), (x.unidades > 1 ? ' (' + x.unidades + ')' : '') + ' se está aclarando: ' + t.que + ' ' + fmtHace(new Date(x.desde).toISOString()) + ' y ' + t.falta + '.');
      }),
      h('span', null, B('No tienes que hacer nada.'), ' Si en 10 minutos sigue igual, saldrá como una diferencia.')));
}

// ── Una diferencia del Mercadillo ───────────────────────────────────────────

function Formulario(props) {
  return h('div', { className: 'aud-form' }, props.children,
    h('div', { style: { display: 'flex', gap: 6, marginLeft: 'auto' } },
      h('button', { className: 'btn btn-chico', onClick: props.onCancelar }, 'Cancelar'),
      h('button', { className: 'btn btn-chico btn-verde', onClick: props.onGuardar, disabled: props.enviando }, props.texto)));
}
function Campo(props) { return h('label', { className: 'aud-campo' }, h('span', null, props.l), props.children); }
function Numero(props) {
  return h('input', { className: 'inp inp-num', style: { width: props.ancho || 80 }, value: props.valor, autoFocus: !!props.foco, placeholder: props.placeholder,
    inputMode: props.decimal ? 'decimal' : 'numeric', onChange: function (e) { props.onChange(e.target.value); } });
}

// «Se vendió…»: la venta manual de siempre, con el precio de lista ya puesto.
function FormVendida(props) {
  var c = props.caja; var x = props.x;
  var sL = useState(c.lotes[0].lote_id); var id = sL[0]; var setId = sL[1];
  var lote = c.lotes.find(function (l) { return l.lote_id === id; }) || c.lotes[0];
  function precioDe(l) { return l.moneda_lista === 'lingos' ? '' : String(l.precio_lista); }
  var sC = useState(String(lote.cantidad)); var cant = sC[0]; var setCant = sC[1];
  var sP = useState(precioDe(lote)); var precio = sP[0]; var setPrecio = sP[1];
  var p = leerNumero(precio);
  function guardar() {
    var n = leerNumero(cant);
    if (!n || n < 1 || n > lote.cantidad || Math.floor(n) !== n) { x.onError('La cantidad debe estar entre 1 y ' + lote.cantidad + '.'); return; }
    if (!p || p < 1 || Math.floor(p) !== p) { x.onError('Escribe lo que pagó el comprador por unidad, en créditos.'); return; }
    x.enviar('/api/compras/' + lote.lote_id + '/vender', { cantidad: n, precio_venta: p, moneda_venta: 'creditos' }, x.nombre + ': venta de ' + und(n) + ' registrada', { sale: n === c.unidades && x.sale });
  }
  return h(Formulario, { onCancelar: x.cerrar, onGuardar: guardar, enviando: x.enviando, texto: 'Registrar venta' },
    c.lotes.length > 1 ? h(Campo, { l: 'Lote' }, h('select', { className: 'inp', value: String(id), onChange: function (e) {
      var l = c.lotes.find(function (y) { return String(y.lote_id) === e.target.value; });
      setId(l.lote_id); setCant(String(l.cantidad)); setPrecio(precioDe(l));
    } }, c.lotes.map(function (l) { return h('option', { key: l.lote_id, value: String(l.lote_id) }, 'Nº ' + l.lote_id + ' · ' + l.cantidad + ' und · ' + lista(l)); }))) : null,
    h(Campo, { l: 'Cantidad' }, h(Numero, { valor: cant, ancho: 70, onChange: setCant })),
    h(Campo, { l: 'Pagó el comprador c/u' }, h(Numero, { valor: precio, ancho: 130, foco: true, onChange: setPrecio })),
    p > 0 ? h('span', { className: 'am-neto' }, 'Te entran ', B(cr(ingresoNeto(p, 'creditos'))), pl(leerNumero(cant), '', ' c/u') + ' (comisión ' + fmtLg(calcularComision(p)) + ')') : null,
    h('div', { className: 'am-resto', style: { flexBasis: '100%' } }, 'Si el Sniper manda esa venta más tarde, quedará en Inventario › Por asignar: descártala ahí.'));
}

function FormOtroKeko(props) {
  var c = props.caja; var x = props.x;
  var sC = useState(String(c.unidades)); var cant = sC[0]; var setCant = sC[1];
  var sK = useState(''); var destino = sK[0]; var setDestino = sK[1];
  function guardar() {
    var n = leerNumero(cant); var hacia = destino.trim();
    if (!n || n < 1 || n > c.unidades || Math.floor(n) !== n) { x.onError('La cantidad debe estar entre 1 y ' + c.unidades + '.'); return; }
    if (!hacia || hacia.toLowerCase() === x.K.toLowerCase()) { x.onError('Escribe el keko donde están (distinto de ' + x.K + ').'); return; }
    x.resolver(c, 'mover', { lotes: tomarLotes(c.lotes, n), hacia: hacia }, x.nombre + ': ' + und(n) + pl(n, ' pasa a ', ' pasan a ') + hacia + ', en la mano', n === c.unidades);
  }
  return h(Formulario, { onCancelar: x.cerrar, onGuardar: guardar, enviando: x.enviando, texto: 'Mover' },
    h(Campo, { l: 'Cantidad' }, h(Numero, { valor: cant, ancho: 70, onChange: setCant })),
    h(Campo, { l: '¿En qué keko ' + pl(c.unidades, 'está', 'están') + '?' }, h('input', { className: 'inp', style: { width: 180 }, value: destino, autoFocus: true, list: 'kekos-conocidos', placeholder: 'Nombre del keko', onChange: function (e) { setDestino(e.target.value); } })));
}

// «Agregar ya publicada…»: entra al inventario directamente en Publicado, con su costo.
function FormAgregar(props) {
  var c = props.caja; var x = props.x;
  var grupos = porPrecio(c.ofertas);
  var sG = useState(0); var i = sG[0]; var setI = sG[1];
  var g = grupos[i] || grupos[0];
  var sC = useState(String(g.ofertas.length)); var cant = sC[0]; var setCant = sC[1];
  var sP = useState(''); var costo = sP[0]; var setCosto = sP[1];
  var sM = useState('creditos'); var moneda = sM[0]; var setMoneda = sM[1];
  var p = leerNumero(costo);
  var gana = p === null || isNaN(p) || moneda !== 'creditos' ? null : ingresoNeto(g.precio, 'creditos') - p;
  function guardar() {
    var n = leerNumero(cant);
    if (!n || n < 1 || n > g.ofertas.length || Math.floor(n) !== n) { x.onError('La cantidad debe estar entre 1 y ' + g.ofertas.length + '.'); return; }
    if (p === null || isNaN(p) || p < 0) { x.onError('Escribe el costo por unidad (0 si fue un regalo).'); return; }
    x.enviar('/api/auditoria/mercadillo/agregar', Object.assign(x.ref(c), { ofertas: g.ofertas.slice(0, n).map(function (o) { return o.offer_id; }), costo: p, moneda: moneda }),
      x.nombre + ': ' + und(n) + pl(n, ' agregada', ' agregadas') + ' en Publicado a ' + cr(g.precio), { sale: n === c.unidades && x.sale });
  }
  return h(Formulario, { onCancelar: x.cerrar, onGuardar: guardar, enviando: x.enviando, texto: 'Agregar como ' + pl(leerNumero(cant), 'publicada', 'publicadas') },
    grupos.length > 1 ? h(Campo, { l: 'Cuál' }, h('select', { className: 'inp', value: String(i), onChange: function (e) { var k = Number(e.target.value); setI(k); setCant(String(grupos[k].ofertas.length)); } },
      grupos.map(function (y, k) { return h('option', { key: k, value: String(k) }, (y.numero_ltd ? '#' + y.numero_ltd : y.ofertas.length + ' und') + ' a ' + cr(y.precio)); }))) : null,
    h(Campo, { l: 'Cantidad' }, h(Numero, { valor: cant, ancho: 70, onChange: setCant })),
    h(Campo, { l: 'Costo c/u' }, h(Numero, { valor: costo, ancho: 110, foco: true, decimal: true, placeholder: '0', onChange: setCosto })),
    h(Campo, { l: 'Moneda' }, h(SelectorMoneda, { valor: moneda, onChange: setMoneda })),
    h('span', { className: 'am-neto' }, 'Queda publicada a ' + cr(g.precio), gana === null ? null : [' · ganancia esperada ', h('b', { key: 'g', style: gana < 0 ? { color: 'var(--red)' } : null }, (gana < 0 ? '−' : '') + cr(Math.abs(gana)))]));
}

export function LineaLote(props) {
  var l = props.lote;
  var r = restante({ estado: 'publicado', publicado_en: l.publicado_en }, Date.now());
  return h('div', { className: 'aud-regreso-lote' },
    h('span', { className: 'mono' }, 'Nº ' + l.lote_id), l.numero_ltd ? h(EtiquetaLtd, { numero: l.numero_ltd }) : null,
    h('b', { className: 'mono' }, l.cantidad + ' und'),
    h('span', null, pl(l.cantidad, 'publicada ', 'publicadas ') + fmtHace(l.publicado_en) + ' ' + (l.publicado_por === 'manual' ? 'por ti' : 'por el Sniper') + ' a ' + lista(l)),
    l.caducada ? h(EtiquetaCaducada, {}) : h('span', { className: 'tag tag-morado' }, h(Ico, { name: 'lock', size: 11, sw: 2.2 }), pl(l.cantidad, 'Caducaba', 'Caducaban') + ' en ' + textoTiempo(r)));
}

// x: { K, nombre, dentro, sale, abierto, abrir, cerrar, enviar, resolver, ref, confirmar, onError,
//      enviando, app: { mano, venta }, falta, sobra, sinKekoEnMano, enLote(id) }
export function CajaMercadillo(props) {
  var c = props.caja; var x = props.x;
  var n = c.unidades;
  var clave = 'mk-' + c.caso + (c.numero_ltd ? '-' + c.numero_ltd : '') + '-';
  var abierto = x.abierto && x.abierto.indexOf(clave) === 0 ? x.abierto.slice(clave.length) : null;
  var espera = hayQueEsperar(c);
  var titulo = null, texto = null, extra = null, botones = [], form = null;
  function boton(k, t, onClick, clase, icono) {
    return h('button', { key: k, className: 'btn btn-chico' + (clase ? ' ' + clase : '') + (abierto === k ? ' activo' : ''), onClick: onClick, disabled: x.enviando }, icono ? h(Ico, { name: icono, size: 12 }) : null, t);
  }
  function conForm(k, t, icono) { return boton(k, t, function () { x.abrir(clave + k); }, '', icono); }
  function precios(ofertas) { var g = porPrecio(ofertas); return g.length === 1 ? 'a ' + cr(g[0].precio) : 'entre ' + cr(Math.min.apply(null, g.map(function (y) { return y.precio; }))) + ' y ' + cr(Math.max.apply(null, g.map(function (y) { return y.precio; }))); }
  function desde(ofertas) { var t = desdeCuando(ofertas); return t ? ' desde ' + cuandoVenta(t) : ''; }
  var numeros = (c.ofertas || []).map(function (o) { return o.numero_ltd; }).filter(Boolean);

  if (c.caso === 'sin_publicar') {
    titulo = x.falta > n ? n + ' de las ' + x.falta + pl(n, ' está', ' están') + ' a la venta' : pl(n, 'Está', 'Están') + ' a la venta en Habbo';
    texto = ['En Habbo hay ', h('b', { key: 'a' }, n + ' a la venta ' + precios(c.ofertas)), desde(c.ofertas) + ', y la app todavía ' + pl(n, 'la tiene', 'las tiene') + ' en la mano.'];
    if (!espera) {
      botones.push(boton('p', pl(n, 'Publicarla', 'Publicarlas') + ' en la app ' + precios(c.ofertas), function () {
        var lotes = (c.correccion || []).map(function (l) { return l.lote_id; }).filter(function (id, i, a) { return a.indexOf(id) === i; });
        x.confirmar({ titulo: pl(n, 'Publicarla', 'Publicarlas') + ' en la app', icono: 'store', textoBoton: 'Publicar',
          mensaje: h('span', null, B(und(n)), ' de «' + x.nombre + '» ' + pl(n, 'pasa', 'pasan') + ' de Comprado a Publicado en ' + x.K + ' ', B(precios(c.ofertas)), ', con la hora real de '
            + pl(n, 'la oferta (' + cuandoVenta(desdeCuando(c.ofertas)) + ')', 'cada oferta') + '.' + (numeros.length || !lotes.length ? '' : pl(lotes.length, ' Sale del lote más antiguo: Nº ', ' Salen de los lotes más antiguos: Nº ') + lotes.join(', Nº ') + '.'),
            x.falta > n ? h('span', { className: 'suave', style: { display: 'block', marginTop: 8, fontSize: 12 } }, pl(x.falta - n, 'La otra seguirá como faltante', 'Las otras ' + (x.falta - n) + ' seguirán como faltantes') + ' hasta que decidas.') : null),
          accion: function () {
            x.enviar('/api/auditoria/mercadillo/publicar', Object.assign(x.ref(c), { ofertas: c.ofertas.map(function (o) { return o.offer_id; }) }), function (r) {
              return x.nombre + ': ' + n + pl(n, ' publicada ', ' publicadas ') + precios(c.ofertas) + ' en ' + x.K + (r.ventas ? '. Además, ' + r.ventas + pl(r.ventas, ' venta por asignar encontró', ' ventas por asignar encontraron') + ' su lote' : '');
            }, { sale: x.sale && x.falta <= n });
          } });
      }, 'btn-verde', 'store'));
    }
  } else if (c.caso === 'volvieron') {
    titulo = ['Es lo que tenías publicado ', h(Etiqueta, { key: 't', clase: 'tag-verde', icono: 'check' }, 'Comprobado')];
    texto = [x.app.venta === n ? pl(n, 'La que la app tiene publicada ', 'Las ' + n + ' que la app tiene publicadas ') : 'De las ' + x.app.venta + ' que la app tiene publicadas, ' + n + ' ',
      h('b', { key: 'a' }, pl(n, 'ya no está a la venta', 'ya no están a la venta')), ' en Habbo, y en la mano ' + pl(x.sobra, 'sobra justo ', x.sobra === n ? 'sobran justo ' : 'sobran '), h('b', { key: 'b' }, x.sobra),
      '. Si ' + pl(n, 'la retiraste, devuélvela', 'las retiraste, devuélvelas') + ' a Comprado.'];
    extra = c.lotes.map(function (l) { return h(LineaLote, { key: l.lote_id, lote: l }); });
    botones.push(boton('v', 'Volvió del Mercadillo' + (n > 1 ? ' (' + n + ')' : ''), function () {
      x.confirmar({ titulo: 'Volvió del Mercadillo', icono: 'undo', textoBoton: 'Volvió del Mercadillo',
        mensaje: h('span', null, B(und(n)), ' de «' + x.nombre + '» ' + pl(n, 'vuelve', 'vuelven') + ' de Publicado a Comprado en ' + x.K + ' (' + c.lotes.map(function (l) { return 'lote Nº ' + l.lote_id + (c.lotes.length > 1 ? ' · ' + und(l.cantidad) : ''); }).join('; ') + ').'),
        accion: function () { x.resolver(c, 'volvio', { lotes: tomarLotes(c.lotes, n) }, x.nombre + ': ' + und(n) + pl(n, ' volvió', ' volvieron') + ' del Mercadillo a Comprado en ' + x.K, x.sobra === n); } });
    }, 'btn-verde', 'undo'));
  } else if (c.caso === 'sin_oferta') {
    titulo = n + pl(n, ' ya no está a la venta', ' ya no están a la venta');
    var uno = c.lotes.length === 1 ? c.lotes[0] : null;
    texto = [uno ? 'La app ' + pl(n, 'la', 'las') + ' tiene ' : 'La app tiene ', h('b', { key: 'a' }, uno ? pl(n, 'publicada', 'publicadas') + ' a ' + lista(uno) : n + ' publicadas'),
      (uno ? ' (' + (n > 1 ? n + ' und del ' : '') + 'lote Nº ' + uno.lote_id + ', desde ' + fmtHace(uno.publicado_en) + ')' : '') + ', pero en Habbo ', h('b', { key: 'b' }, pl(n, 'ya no está a la venta', 'ya no están a la venta')),
      x.dentro ? ', ni llegó su venta.' : ', ni en la mano, ni llegó su venta.'];
    if (!uno) extra = c.lotes.map(function (l) { return h(LineaLote, { key: l.lote_id, lote: l }); });
    botones.push(conForm('vendida', pl(n, 'Se vendió…', 'Se vendieron…')), conForm('otro', pl(n, 'Está en otro keko', 'Están en otro keko')),
      boton('b', 'Borrar', function () {
        x.confirmar({ titulo: 'Borrar unidades', peligro: true, icono: 'trash', textoBoton: 'Borrar',
          mensaje: h('span', null, 'Se eliminan ', B(und(n)), pl(n, ' publicada', ' publicadas') + ' de «' + x.nombre + '» del keko ' + x.K + ', sin registrar venta ni pérdida.'),
          accion: function () { x.resolver(c, 'borrar', { lotes: tomarLotes(c.lotes, n) }, x.nombre + ': ' + und(n) + pl(n, ' borrada', ' borradas'), true); } });
      }, 'btn-peligro'));
    if (abierto === 'vendida') form = h(FormVendida, { caja: c, x: x });
    if (abierto === 'otro') form = h(FormOtroKeko, { caja: c, x: x });
  } else if (c.caso === 'sin_registrar') {
    titulo = n + pl(n, ' a la venta sin registrar', ' a la venta sin registrar');
    texto = ['En Habbo hay ', h('b', { key: 'a' }, n + (x.dentro || x.app.mano + x.app.venta ? ' más' : '') + ' a la venta ' + precios(c.ofertas)), desde(c.ofertas) + ', y la app no ' + pl(n, 'la tiene registrada', 'las tiene registradas') + '.'];
    if (!espera) {
      if (x.sinKekoEnMano) botones.push(boton('k', 'Son de este keko (' + x.sinKekoEnMano + ' sin asignar)', function () {
        var m = Math.min(n, x.sinKekoEnMano);
        x.enviar('/api/auditoria/mover', { furni_id: c.furni_id, cantidad: m, desde: null, hacia: x.K }, x.nombre + ': ' + und(m) + pl(m, ' asignada a ', ' asignadas a ') + x.K + '. Ahora publícala' + pl(m, '', 's') + ' con un clic');
      }, 'btn-verde'));
      else if (c.sin_keko > 0) extra = h('div', { className: 'am-resto' }, 'En Publicado tienes ' + c.sin_keko + ' sin keko de este furni: si ' + pl(n, 'es una de esas', 'son esas') + ', no ' + pl(n, 'la', 'las') + ' agregues (contaría dos veces) y quita' + pl(n, 'la', 'las') + ' de la auditoría.');
      botones.push(conForm('agregar', pl(n, 'Agregar ya publicada…', 'Agregar ya publicadas…'), 'plus'));
    }
    botones.push(boton('q', 'Quitar de la auditoría', function () {
      x.enviar('/api/auditoria/mercadillo/quitar', { keko: x.K, ofertas: c.ofertas.map(function (o) { return o.offer_id; }) }, x.nombre + ': ' + n + pl(n, ' oferta fuera', ' ofertas fuera') + ' de la auditoría', { sale: x.sale });
    }, 'btn-quitar a-la-derecha', 'minus'));
    if (abierto === 'agregar' && !espera) form = h(FormAgregar, { caja: c, x: x });
  } else if (c.caso === 'precio_distinto') {
    var cambios = c.correccion || [];
    titulo = n + pl(n, ' a la venta con otros datos', ' a la venta con otros datos');
    extra = cambios.map(function (y, i) {
      var hora = y.que === 'hora'; var conHora = y.que !== 'precio';
      return h('div', { key: i, className: 'am-cambio' }, h(Ico, { name: hora ? 'reloj' : 'tag', size: 13, color: 'var(--gold)' }),
        x.app.venta > 1 ? h('span', { className: 'mono' }, y.cantidad + ' ×') : null,
        h('span', null, 'En la app: ', h('span', { className: 'de' }, (hora ? '' : lista({ precio_lista: y.precio_antes, moneda_lista: y.moneda_antes })) + (y.numero_ltd ? ', sin número' : '') + (hora ? cuandoVenta(y.publicado_antes) || 'sin hora' : ''))),
        h(Ico, { name: 'ir', size: 13, color: 'var(--text3)' }),
        h('span', null, 'En Habbo: ', h('b', { className: 'mono' }, hora ? cuandoVenta(y.publicado_en) : cr(y.precio)), conHora && !hora && y.publicado_en ? h('span', { className: 'tenue' }, ' · publicada ' + cuandoVenta(y.publicado_en)) : null),
        y.numero_ltd ? h(EtiquetaLtd, { numero: y.numero_ltd }) : null);
    });
    if (!espera && cambios.length) {
      var t = textoCorregir(cambios);
      botones.push(boton('c', typeof t === 'string' ? t : 'Poner el precio de Habbo (' + cr(t.precio) + ')', function () {
        x.confirmar({ titulo: cambios.length === 1 && cambios[0].numero_ltd ? 'Poner número y precio' : 'Corregir lo publicado', icono: 'tag', textoBoton: 'Corregir',
          mensaje: h('span', null, cambios.map(function (y, i) {
            var parte = x.enLote(y.lote_id) > y.cantidad;
            return h('span', { key: i, style: { display: 'block' } }, (parte ? y.cantidad + ' de las ' + x.enLote(y.lote_id) + ' unidades del lote' : 'El lote') + ' Nº ' + y.lote_id + ' de «' + x.nombre + '» queda' + (parte ? pl(y.cantidad, '', 'n') : '') + ' ', y.numero_ltd ? ['como ', h('b', { key: 'n' }, '#' + y.numero_ltd), ', '] : null, 'a ', B(cr(y.precio)), y.publicado_en ? ', publicada ' + cuandoVenta(y.publicado_en) : '', '.');
          })),
          accion: function () {
            x.enviar('/api/auditoria/mercadillo/corregir', Object.assign(x.ref(c), { cambios: cambios.map(function (y) { return { lote_id: y.lote_id, cantidad: y.cantidad, precio: y.precio, publicado_en: y.publicado_en, numero_ltd: y.numero_ltd }; }) }),
              x.nombre + (cambios.length === 1 ? (cambios[0].numero_ltd ? ': es el #' + cambios[0].numero_ltd + ', a ' : ': ahora a ') + cr(cambios[0].precio) : ': ' + und(n) + ' corregidas'), { sale: x.sale });
          } });
      }, 'btn-verde', 'check'));
    }
  } else {
    titulo = 'Por identificar';
    texto = 'En Habbo hay ' + n + ' LTD a la venta ' + precios(c.ofertas) + desde(c.ofertas) + (numeros.length ? ' (#' + numeros.join(', #') + ')' : '')
      + ', pero ese código es de un furni de suelo y de otro de pared, y Habbo no dice cuál. Compruébalo en el juego: no cuenta como pendiente.';
  }
  return h('div', { className: x.dentro ? 'am-caja' : 'am-suelta' },
    x.dentro ? h('div', { className: 'am-caja-t' }, h(Ico, { name: 'store', size: 14 }), titulo, c.numero_ltd ? h(EtiquetaLtd, { numero: c.numero_ltd }) : null) : null,
    texto ? h('div', { className: 'am-caja-txt' }, texto) : null,
    extra, h(Porque, { texto: porque(c) }),
    botones.length ? h('div', { className: x.dentro ? 'am-pie' : 'aud-acc' }, botones) : null,
    form);
}

// Dentro de una tarjeta que se ve, lo que todavia se esta aclarando: una linea gris.
export function LineaAclarando(props) {
  var t = textoAclarando(Object.assign({}, props.caja, props.caja.aclarando));
  return h('div', { className: 'am-sigue' }, h(Ico, { name: 'reloj', size: 13, color: 'var(--text3)' }),
    h('span', null, props.caja.unidades + pl(props.caja.unidades, ' se está aclarando: ', ' se están aclarando: ') + t.que + ' y ' + t.falta + '.'));
}
