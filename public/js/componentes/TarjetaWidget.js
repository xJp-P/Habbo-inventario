// public/js/componentes/TarjetaWidget.js — Ajustes › «Widget del iPhone» (v2.3.0; maqueta
// aprobada el 24-12-2026).
//
// El widget lee el Resumen y los kekos con un token propio, que solo sirve para leer
// (resumen_widget, migracion 20261022000000). Aqui se crea uno por iPhone, se ve cuando leyo por
// ultima vez y se revoca. Al crearlo salen los tres datos que pide el widget, con sus mismos
// nombres y en su mismo orden; el token no se vuelve a mostrar (en la base queda solo su huella).
//
// Revocar lo borra: a diferencia de los tokens del Sniper, no hay datos suyos que conservar. Los
// revocados desde el SQL Editor (scripts/widget/2-revocar-tokens.sql) si salen, para quitarlos.
//
// Mientras algun token no se haya usado, la tarjeta vuelve a mirar cada 20 s: asi se ve que el
// widget recien configurado ya leyo. Sin la migracion solo pide instalarla.

import { h, useState, useEffect } from '../core/react.js';
import { API } from '../core/api.js';
import { datosDelWidget, estadoToken, esperandoUso } from '../core/widget.js';
import { alPortapapeles } from '../core/portapapeles.js';
import { _submitGuard } from '../core/ui.js';
import { Ico } from './iconos.js';
import { Confirmar } from './base.js';

var ESPERA_USO_MS = 20000;

// props: conexion (/api/sniper/conexion), onAviso, onError.
export function TarjetaWidget(props) {
  var sD = useState(null); var datos = sD[0]; var setDatos = sD[1];        // { disponible, tokens }
  var sN = useState(''); var nombre = sN[0]; var setNombre = sN[1];
  var sNv = useState(null); var nuevo = sNv[0]; var setNuevo = sNv[1];     // el recien creado, con su token
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];
  var sC = useState(null); var revocando = sC[0]; var setRevocando = sC[1];
  var sE = useState(false); var fallo = sE[0]; var setFallo = sE[1];
  var demo = !!(props.conexion && props.conexion.demo);
  var tokens = datos && datos.tokens ? datos.tokens : [];

  function cargar() {
    return API.get('/api/widget/tokens').then(function (r) { if (r) setDatos(r); setFallo(!r); });
  }
  useEffect(function () { cargar(); }, []);
  var esperando = !demo && esperandoUso(tokens);
  useEffect(function () {
    if (!esperando) return;
    // Sin avisos: si falla (sin internet), se queda lo que se veia y no se insiste.
    var t = setInterval(function () {
      API.intentar('GET', '/api/widget/tokens').then(function (r) { if (r.datos) setDatos(r.datos); else clearInterval(t); });
    }, ESPERA_USO_MS);
    return function () { clearInterval(t); };
  }, [esperando]);

  function crear() {
    if (!nombre.trim()) { props.onError('Ponle un nombre (p. ej. «iPhone de casa»).'); return; }
    _submitGuard(enviando, setEnviando, function () {
      return API.post('/api/widget/tokens', { nombre: nombre }).then(function (r) { if (r) { setNuevo(r); setNombre(''); return cargar(); } });
    });
  }
  function quitar(t, aviso) {
    _submitGuard(enviando, setEnviando, function () {
      return API.del('/api/widget/tokens/' + t.id).then(function (r) {
        if (r) { if (nuevo && nuevo.id === t.id) setNuevo(null); props.onAviso(aviso); }
        return cargar();
      });
    });
  }
  function copiar(d) {
    alPortapapeles(d.valor).then(function (ok) {
      if (ok) props.onAviso(d.aviso); else props.onError('No se pudo copiar. Selecciona el texto y cópialo a mano.');
    });
  }

  function cajaNuevo() {
    return h('div', { className: 'token-nuevo wg-nuevo' },
      h('div', { style: { fontWeight: 700, color: 'var(--green)', marginBottom: 2 } }, 'Token de «' + nuevo.nombre + '» — cópialo ahora, no se vuelve a mostrar'),
      h('div', { className: 'suave', style: { fontSize: 12, marginBottom: 8 } }, 'El widget te pide estos tres datos:'),
      datosDelWidget(props.conexion, nuevo.token).map(function (d) {
        return h('div', { key: d.nombre, className: 'wg-dato' },
          h('span', { className: 'suave' }, d.nombre),
          h('span', { className: 'codigo wg-cod' }, d.valor),
          h('button', { className: 'btn' + (d.principal ? ' btn-verde' : ''), title: 'Copiar', 'aria-label': 'Copiar ' + d.nombre, onClick: function () { copiar(d); } },
            h(Ico, { name: 'copy', size: 14 }), 'Copiar'));
      }),
      h('div', { className: 'wg-pie' },
        h('span', { className: 'suave' }, 'Si copias desde la app en tu Mac, puedes pegarlo directo en el iPhone.'),
        h('button', { className: 'btn btn-chico', onClick: function () { setNuevo(null); } }, h(Ico, { name: 'check', size: 12 }), 'Listo, ya lo guardé')));
  }
  function fila(t) {
    var e = estadoToken(t, Date.now());
    return h('div', { key: t.id, className: 'wg-fila' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { className: 'wg-nombre' }, h('span', null, t.nombre), t.revocado ? h('span', { className: 'tag tag-gris' }, 'Revocado') : null),
        h('div', { className: 'wg-det suave' }, e.vivo ? h('span', { className: 'wg-punto' }) : null, e.texto,
          h('span', { className: 'tenue' }, ' · ', h('span', { className: 'mono' }, t.prefijo + '…'), ' · ' + e.creado))),
      t.revocado
        ? h('button', { className: 'btn-icono', title: 'Quitar de la lista', 'aria-label': 'Quitar «' + t.nombre + '» de la lista', disabled: enviando,
            onClick: function () { quitar(t, 'Token quitado de la lista'); } }, h(Ico, { name: 'trash', size: 14, color: 'var(--red)' }))
        : h('button', { className: 'btn btn-chico btn-peligro', disabled: enviando, onClick: function () { setRevocando(t); } }, 'Revocar'));
  }

  var cuerpo;
  if (demo) {
    cuerpo = h('div', { className: 'aviso', style: { fontSize: 13 } }, 'En el modo demo los datos viven en este equipo y el iPhone no puede leerlos. El widget necesita tu Supabase.');
  } else if (!datos || !props.conexion) {
    cuerpo = fallo
      ? h('button', { className: 'btn btn-chico', onClick: function () { cargar(); } }, h(Ico, { name: 'refresh', size: 12 }), 'Reintentar')
      : h('div', { className: 'card-sub' }, 'Cargando…');
  } else if (!datos.disponible) {
    cuerpo = h('div', { className: 'aviso aviso-ambar', style: { fontSize: 13 } }, 'Para usar el widget instala la migración 20261022000000_resumen_widget.sql en el SQL Editor de tu Supabase.');
  } else {
    cuerpo = [
      nuevo ? h('div', { key: 'n' }, cajaNuevo()) : null,
      h('div', { key: 'l', className: 'fld-l', style: { marginTop: 4 } }, 'Tus iPhone'),
      tokens.length ? h('div', { key: 't' }, tokens.map(fila))
        : h('div', { key: 't', className: 'suave', style: { fontSize: 13, padding: '4px 0 8px' } }, 'Aún no hay ninguno. Crea un token y pégalo en el widget.'),
      h('div', { key: 'c', style: { display: 'flex', gap: 8, marginTop: 10 } },
        h('input', { className: 'inp', placeholder: 'Nombre (p. ej. iPhone de casa)', 'aria-label': 'Nombre del iPhone', maxLength: 60, value: nombre,
          onChange: function (e) { setNombre(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter') crear(); } }),
        h('button', { className: 'btn btn-verde', style: { whiteSpace: 'nowrap' }, onClick: crear, disabled: enviando }, h(Ico, { name: 'key', size: 14 }), 'Crear token')),
      h('div', { key: 'p', className: 'tenue wg-nota' }, 'Quien tenga un token puede ver tus montos y los nombres de tus kekos. Si pierdes el teléfono, revócalo aquí.'),
    ];
  }

  return h('div', { className: 'card' },
    revocando ? h(Confirmar, { titulo: 'Revocar token', peligro: true, icono: 'key', textoBoton: 'Revocar',
      mensaje: h('span', null, '¿Revocar el token de ', h('b', null, '«' + revocando.nombre + '»'), '? Ese widget dejará de leer tus datos al instante y saldrá de la lista. Para volver a usarlo tendrás que crear otro.'),
      onClose: function () { setRevocando(null); },
      onConfirmar: function () { var t = revocando; setRevocando(null); quitar(t, 'Token revocado'); } }) : null,
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
      h(Ico, { name: 'movil', size: 16, color: 'var(--green)' }),
      h('div', { className: 'card-titulo' }, 'Widget del iPhone'),
      h('span', { className: 'tag tag-verde', style: { marginLeft: 'auto' } }, 'Solo lectura')),
    h('div', { className: 'card-sub', style: { marginBottom: 10, lineHeight: 1.5 } }, 'Tu Resumen y tus kekos en la pantalla de inicio. Cada iPhone usa su propio token, que solo sirve para leer: con él nadie puede cambiar nada.'),
    cuerpo);
}
