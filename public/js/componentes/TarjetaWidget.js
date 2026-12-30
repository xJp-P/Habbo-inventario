// public/js/componentes/TarjetaWidget.js — Ajustes › «Widget del iPhone» (v2.3.0; para todos desde
// la v2.3.1, maqueta aprobada el 25-12-2026).
//
// El widget lee el Resumen y los kekos con un token propio, que solo sirve para leer
// (resumen_widget, dos migraciones opcionales). La tarjeta dice en que punto esta cada
// usuario (core/widget.js estadoTarjeta): que es, si le falta la migracion, si le falta el iPhone,
// o la lista de sus iPhone con su ultima lectura. Configurarlo es cosa de modales/WidgetModal.js.
//
// Revocar deja de leer al instante y saca el token de la lista: no hay datos suyos que conservar.
// Los revocados que salen aqui vienen del SQL Editor (scripts/widget/2-revocar-tokens.sql).
//
// Mientras algun token no se haya usado, la tarjeta vuelve a mirar cada 20 s.
//
// A quien ya usa el widget y no tiene la segunda migracion (los botones de periodo, widget 1.2.0) se
// le avisa aqui, con un recorrido corto: el script nuevo y la base.

import { h, useState, useEffect } from '../core/react.js';
import { API } from '../core/api.js';
import { GUIA, estadoTarjeta, estadoToken, esperandoUso, hayNovedad } from '../core/widget.js';
import { _submitGuard } from '../core/ui.js';
import { WidgetModal, VistaPreviaWidget } from '../modales/WidgetModal.js';
import { Ico } from './iconos.js';
import { Confirmar } from './base.js';

var ESPERA_USO_MS = 20000;

function Guia() {
  return h('a', { className: 'btn-enlace', style: { fontSize: 13 }, href: GUIA, target: '_blank', rel: 'noopener noreferrer' }, 'Ver la guía completa');
}

// props: conexion (/api/sniper/conexion), widget (/api/widget/tokens, { fallo } o null), onWidget, onAviso, onError.
export function TarjetaWidget(props) {
  var sA = useState(null); var asistente = sA[0]; var setAsistente = sA[1];   // el paso en que se abre, o 'actualizar'
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];
  var sC = useState(null); var revocando = sC[0]; var setRevocando = sC[1];
  var estado = estadoTarjeta(props.widget, props.conexion);
  var tokens = (props.widget && props.widget.tokens) || [];

  function cargar() {
    return API.get('/api/widget/tokens').then(function (r) { if (r) props.onWidget(r); });
  }
  var esperando = asistente === null && estado === 'en_uso' && esperandoUso(tokens);   // el asistente ya mira por su cuenta
  useEffect(function () {
    if (!esperando) return;
    // Sin avisos: si falla (sin internet), se queda lo que se veia y no se insiste.
    var t = setInterval(function () {
      API.intentar('GET', '/api/widget/tokens').then(function (r) { if (r.datos) props.onWidget(r.datos); else clearInterval(t); });
    }, ESPERA_USO_MS);
    return function () { clearInterval(t); };
  }, [esperando]);

  function terminar(pedido, aviso) {
    _submitGuard(enviando, setEnviando, function () {
      return pedido().then(function (r) { if (r) props.onAviso(aviso); return cargar(); });
    });
  }
  function revocar(t) { terminar(function () { return API.post('/api/widget/tokens/' + t.id + '/revocar', {}); }, 'Token revocado'); }
  function quitar(t) { terminar(function () { return API.del('/api/widget/tokens/' + t.id); }, 'Token quitado de la lista'); }

  function fila(t) {
    var e = estadoToken(t, Date.now());
    return h('div', { key: t.id, className: 'wg-fila' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { className: 'wg-nombre' }, h('span', null, t.nombre), t.revocado ? h('span', { className: 'tag tag-gris' }, 'Revocado') : null),
        h('div', { className: 'wg-det suave' }, e.vivo ? h('span', { className: 'wg-punto' }) : null, e.texto,
          h('span', { className: 'tenue' }, ' · ', h('span', { className: 'mono' }, t.prefijo + '…'), ' · ' + e.creado))),
      t.revocado
        ? h('button', { className: 'btn-icono', title: 'Quitar de la lista', 'aria-label': 'Quitar «' + t.nombre + '» de la lista', disabled: enviando,
            onClick: function () { quitar(t); } }, h(Ico, { name: 'trash', size: 14, color: 'var(--red)' }))
        : h('button', { className: 'btn btn-chico btn-peligro', disabled: enviando, onClick: function () { setRevocando(t); } }, 'Revocar'));
  }

  function cuerpo() {
    if (estado === 'en_uso') return [
      h('div', { key: 's', className: 'card-sub wp-sub' }, 'Tu Resumen y tus kekos en la pantalla de inicio. Cada iPhone usa su propio token, que solo sirve para leer. ', h(Guia)),
      hayNovedad(props.widget) ? h('div', { key: 'n', className: 'aviso wp-nuevo' },
        h('span', null, h('b', null, 'Hay una versión nueva del widget'), ', con botones para ver Hoy, 7 días, 30 días y Todo. Son dos pasos y tu conexión se conserva.'),
        h('button', { className: 'btn btn-verde btn-chico', onClick: function () { setAsistente('actualizar'); } }, 'Actualizar el widget')) : null,
      h('div', { key: 'l', className: 'fld-l', style: { marginTop: 4 } }, 'Tus iPhone'),
      h('div', { key: 'f' }, tokens.map(fila)),
      h('div', { key: 'a', className: 'wp-acc' },
        h('button', { className: 'btn btn-verde', onClick: function () { setAsistente(2); } }, h(Ico, { name: 'plus', size: 14 }), 'Agregar un iPhone'),
        h('span', { className: 'tenue wp-nota', style: { flex: 1, minWidth: 200 } }, 'Si pierdes el teléfono, revoca su token: deja de leer al instante.')),
    ];
    var listo = estado === 'sin_tokens'; var texto = null;
    if (estado === 'demo') texto = 'En el modo demo los datos viven en este equipo y el iPhone no puede leerlos. El widget necesita tu Supabase.';
    if (estado === 'incompatible') texto = 'El widget solo lee proyectos con una dirección que termina en supabase.co.';
    return h('div', { className: 'wp-cuerpo' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { className: 'card-sub', style: { fontSize: 13, lineHeight: 1.55 } }, 'Tu ganancia, lo que tienes a la venta y tus kekos, en la pantalla de inicio de tu iPhone. Es gratis y solo lee: desde el widget nadie puede cambiar nada.'),
        texto ? h('div', { className: 'aviso', style: { fontSize: 13, marginTop: 12, lineHeight: 1.5 } }, texto)
          : estado === 'fallo' ? h('div', { className: 'aviso', style: { fontSize: 13, marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 } }, h('span', { style: { flex: 1 } }, 'No se pudo consultar tu Supabase.'), h('button', { className: 'btn btn-chico', onClick: cargar }, 'Reintentar'))
          : h('div', { className: 'wp-estado' + (listo ? ' pos' : ' suave') }, listo ? h(Ico, { name: 'check', size: 14, sw: 2.4 }) : null,
            estado === 'cargando' ? 'Comprobando tu Supabase…' : listo ? 'Tu Supabase ya está listo. Falta tu iPhone.' : 'Son 4 pasos y la app te lleva de la mano.'),
        h('div', { className: 'wp-acc' },
          texto || estado === 'fallo' ? null : h('button', { className: 'btn btn-verde', disabled: estado === 'cargando', onClick: function () { setAsistente(listo ? 1 : 0); } }, h(Ico, { name: 'movil', size: 14 }), listo ? 'Conectar mi iPhone' : 'Configurar el widget'),
          h(Guia))),
      h(VistaPreviaWidget));
  }

  return h('div', { className: 'card' },
    asistente === null ? null : h(WidgetModal, { conexion: props.conexion, widget: props.widget, desde: asistente === 'actualizar' ? 0 : asistente, actualizar: asistente === 'actualizar',
      onTokens: props.onWidget, onAviso: props.onAviso, onError: props.onError, onClose: function () { setAsistente(null); } }),
    revocando ? h(Confirmar, { titulo: 'Revocar token', peligro: true, icono: 'key', textoBoton: 'Revocar',
      mensaje: h('span', null, '¿Revocar el token de ', h('b', null, '«' + revocando.nombre + '»'), '? Ese widget dejará de leer tus datos al instante y saldrá de la lista. Para volver a usarlo tendrás que agregarlo otra vez.'),
      onClose: function () { setRevocando(null); },
      onConfirmar: function () { var t = revocando; setRevocando(null); revocar(t); } }) : null,
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
      h(Ico, { name: 'movil', size: 16, color: 'var(--green)' }),
      h('div', { className: 'card-titulo' }, 'Widget del iPhone'),
      h('span', { className: 'tag ' + (estado === 'en_uso' ? 'tag-verde' : 'tag-gris'), style: { marginLeft: 'auto' } }, estado === 'en_uso' ? 'Solo lectura' : 'Opcional')),
    cuerpo());
}
