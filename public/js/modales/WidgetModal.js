// public/js/modales/WidgetModal.js — el asistente del widget del iPhone (v2.3.1; maqueta aprobada
// el 25-12-2026): Supabase → Script → Conectar → Widget.
//
//   Supabase  copiar de una vez las migraciones que falten (dos, opcionales) y esperar a la base
//   Script    poner scripts/widget/HabboInventario.js en Scriptable, con ese nombre exacto
//   Conectar  crear un token y pasarlo con un codigo QR, o los tres datos a mano
//   Widget    ponerlo en la pantalla de inicio
//
// Con `actualizar` son dos pasos, para quien ya lo usa: el script nuevo y la base. La base va al
// final porque es lo unico que la app puede comprobar: al terminar, el aviso de la tarjeta se va.
//
// La app se entera sola de cada paso: pregunta cada pocos segundos si la base ya tiene la
// migracion y si el token ya leyo. Al conectar, el script lee en ese momento, asi que «ya leyo»
// llega con el codigo recien escaneado, y el codigo desaparece de la pantalla.
//
// EL TOKEN vive solo en el estado de esta ventana: ni el ni su codigo QR se guardan, se registran
// o vuelven a pedirse. Al cerrar se pierden; por eso se pregunta si todavia no se uso.
//
// props: conexion (/api/sniper/conexion), widget (/api/widget/tokens), desde (paso), actualizar,
//        onTokens, onAviso, onError, onClose.

import { h, useState, useEffect } from '../core/react.js';
import { API } from '../core/api.js';
import { NOMBRE_SCRIPT, GUIA, GUIA_SCRIPT, GUIA_ACTUALIZAR, MIGRACIONES_WIDGET, migracionesQueFaltan, datosDelWidget, direccionQR } from '../core/widget.js';
import { alPortapapeles } from '../core/portapapeles.js';
import { _submitGuard } from '../core/ui.js';
import { Ico } from '../componentes/iconos.js';
import { Modal, Confirmar } from '../componentes/base.js';
import { CodigoQR } from '../componentes/CodigoQR.js';
import { enlacesSupabase } from '../vistas/Acceso.js';

var PASOS = ['Supabase', 'Script', 'Conectar', 'Widget'];
var PASOS_ACTUALIZAR = ['Script', 'Supabase'];
var CADA_MS = 4000;

// En un Mac, lo que se copia se puede pegar en el iPhone (misma cuenta de Apple).
function esMac() { return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || ''); }

function Instrucciones(props) {
  return h('ol', { className: 'instrucciones', style: props.style }, props.lista.map(function (x, i) { return h('li', { key: i }, x); }));
}
function b(texto) { return h('b', { key: texto }, texto); }
function nombreScript() { return h('b', { key: 'nombre', className: 'mono' }, NOMBRE_SCRIPT); }

function Espera(props) {
  if (props.listo) return h('div', { className: 'wp-espera ok', role: 'status' }, h(Ico, { name: 'check', size: 16, sw: 2.4 }), h('span', null, props.listo));
  return h('div', { className: 'wp-espera', role: 'status' }, h('div', { className: 'spinner' }), h('span', { style: { flex: 1 } }, props.texto), props.children);
}

export function VistaPreviaWidget() {
  return h('img', { className: 'wp-prev', src: '/img/widget-ejemplo.webp', width: 172, height: 180, alt: 'Así se ve el widget, con datos inventados', title: 'Ejemplo con datos inventados' });
}

export function WidgetModal(props) {
  var sP = useState(props.desde); var paso = sP[0]; var setPaso = sP[1];
  var PASOS_AQUI = props.actualizar ? PASOS_ACTUALIZAR : PASOS; var cual = PASOS_AQUI[paso];
  var primero = props.desde ? 1 : 0;                                           // hasta donde deja volver «Atrás»
  var tokens = (props.widget && props.widget.tokens) || [];
  var baseLista = !!props.widget && !migracionesQueFaltan(props.widget).length;
  // Lo que faltaba al abrir: el paso no cambia de texto cuando la base ya lo tiene.
  var sF = useState(function () { var f = migracionesQueFaltan(props.widget); return f.length ? f : MIGRACIONES_WIDGET; }); var porInstalar = sF[0];
  var sC = useState(false); var copiado = sC[0]; var setCopiado = sC[1];        // el SQL
  var sB = useState(false); var buscando = sB[0]; var setBuscando = sB[1];
  var sN = useState(tokens.length ? '' : 'iPhone de casa'); var nombre = sN[0]; var setNombre = sN[1];
  var sT = useState(null); var nuevo = sT[0]; var setNuevo = sT[1];             // el recien creado, con su token
  var sV = useState(false); var visible = sV[0]; var setVisible = sV[1];        // el codigo QR, a la vista
  var sM = useState(false); var aMano = sM[0]; var setAMano = sM[1];
  var sE = useState(false); var enviando = sE[0]; var setEnviando = sE[1];
  var sX = useState(false); var cerrando = sX[0]; var setCerrando = sX[1];

  var suyo = nuevo ? tokens.filter(function (t) { return t.id === nuevo.id; })[0] : null;
  var leyo = !!(suyo && suyo.ultimo_uso);
  var esperaBase = cual === 'Supabase' && !baseLista;
  var esperaIphone = !!nuevo && !leyo;

  // Mientras haya algo que esperar. Una consulta a la vez, y sin avisos: si falla (sin internet),
  // se intenta en la siguiente vuelta.
  useEffect(function () {
    if (!esperaBase && !esperaIphone) return;
    var sigue = true; var reloj = null; var ocupado = false;
    function mirar() {
      if (!sigue || ocupado) return;
      ocupado = true; clearTimeout(reloj);
      API.intentar('GET', '/api/widget/tokens').then(function (r) {
        ocupado = false;
        if (!sigue) return;
        reloj = setTimeout(mirar, CADA_MS);
        if (r.datos) props.onTokens(r.datos);
      });
    }
    reloj = setTimeout(mirar, CADA_MS);
    window.addEventListener('focus', mirar);
    return function () { sigue = false; clearTimeout(reloj); window.removeEventListener('focus', mirar); };
  }, [esperaBase, esperaIphone]);

  function cerrar() { if (esperaIphone) setCerrando(true); else props.onClose(); }
  useEffect(function () {
    function tecla(e) { if (e.key === 'Escape' && !cerrando) cerrar(); }
    document.addEventListener('keydown', tecla);
    return function () { document.removeEventListener('keydown', tecla); };
  });

  function copiar(texto, aviso, siFalla) {
    return alPortapapeles(texto).then(function (ok) { if (ok) props.onAviso(aviso); else props.onError(siFalla || 'No se pudo copiar. Selecciona el texto y cópialo a mano.'); return ok; });
  }
  function copiarSql() {
    Promise.all(porInstalar.map(function (m) { return API.get('/api/instalacion/sql/' + m); })).then(function (rs) {
      if (rs.some(function (r) { return !r; })) return;
      copiar(rs.map(function (r) { return r.sql; }).join('\n\n'), 'SQL copiado', 'No se pudo copiar. Copia el contenido de ' + porInstalar.join(' y ') + ', en la carpeta supabase/migrations del proyecto.').then(function (ok) { if (ok) setCopiado(true); });
    });
  }
  function copiarScript() {
    API.get('/api/widget/script').then(function (r) { if (r) copiar(r.script, 'Script copiado', 'No se pudo copiar. Cópialo desde la guía.'); });
  }
  function comprobar() {
    _submitGuard(buscando, setBuscando, function () {
      return API.get('/api/widget/tokens').then(function (r) {
        if (!r) return;
        props.onTokens(r);
        if (migracionesQueFaltan(r).length) props.onError('Todavía no aparece. Revisa que el SQL Editor diga «Success» y espera unos segundos.');
      });
    });
  }
  function crear() {
    if (!nombre.trim()) { props.onError('Ponle un nombre (p. ej. «iPhone de casa»).'); return; }
    _submitGuard(enviando, setEnviando, function () {
      return API.post('/api/widget/tokens', { nombre: nombre }).then(function (r) {
        if (!r) return;
        setNuevo(r);
        return API.get('/api/widget/tokens').then(function (l) { if (l) props.onTokens(l); });
      });
    });
  }

  function pasoSupabase() {
    return [
      h('div', { key: 't', className: 'wp-t' }, props.actualizar ? 'Actualiza tu Supabase' : 'Prepara tu Supabase'),
      h(Instrucciones, { key: 'i', lista: [
        ['Copia el texto. ', h('button', { key: 'c', className: 'btn btn-chico' + (copiado ? ' btn-verde' : ''), onClick: copiarSql }, h(Ico, { name: copiado ? 'check' : 'copy', size: 12 }), copiado ? 'Copiado' : 'Copiar el SQL')],
        ['Ábrelo en tu proyecto. ', h('a', { key: 'a', className: 'btn btn-chico', href: enlacesSupabase(props.conexion.url_proyecto).sql, target: '_blank', rel: 'noopener noreferrer' }, h(Ico, { name: 'external', size: 12 }), 'Abrir el SQL Editor')],
        ['Pégalo, pulsa ', b('Run'), ' y vuelve aquí: la app lo detecta sola.'],
      ] }),
      h(Espera, { key: 'e', listo: !baseLista ? null : props.actualizar ? 'Listo: los botones salen la próxima vez que se actualice el widget.' : 'Listo: tu Supabase ya puede darle el resumen al widget.', texto: 'Esperando a que lo ejecutes…' },
        h('button', { className: 'btn btn-chico', onClick: comprobar, disabled: buscando }, 'Comprobar ahora')),
      h('div', { key: 'n', className: 'tenue wp-nota' }, porInstalar.length > 1 ? 'Son las migraciones 26 y 27, opcionales: no cambian tus lotes ni tus ventas.' : 'Es la migración 27, opcional: no cambia tus lotes, tus ventas ni tu conexión.'),
    ];
  }

  function copiaMac() {
    return esMac() ? h('div', { key: 'm', className: 'aviso', style: { display: 'flex', alignItems: 'center', gap: 10 } },
      h('span', { style: { flex: 1 } }, '¿Tu Mac y tu iPhone usan la misma cuenta de Apple? Cópialo aquí y pégalo allá.'),
      h('button', { className: 'btn btn-chico', onClick: copiarScript }, h(Ico, { name: 'copy', size: 12 }), 'Copiar el script')) : null;
  }
  function pasoScriptNuevo() {
    return [
      h('div', { key: 't', className: 'wp-t' }, 'Pon el script nuevo en tu iPhone'),
      h('div', { key: 'q', className: 'wp-qr' },
        h('div', { className: 'wp-cod' }, h(CodigoQR, { texto: GUIA_ACTUALIZAR, modulo: 3, etiqueta: 'Código QR que abre la guía en el iPhone' })),
        h(Instrucciones, { lista: [
          ['Apunta la ', b('Cámara'), ' a este código: abre la guía en el iPhone, con el script nuevo para copiar.'],
          ['En Scriptable, toca los ', b('tres puntos'), ' de ', nombreScript(), ' para abrirlo.'],
          ['Selecciona todo, bórralo y pega el nuevo. Toca ', b('Done'), '.'],
        ] })),
      h('div', { key: 'n', className: 'aviso wp-nota' }, 'Deja el mismo nombre y no escanees nada más: tu conexión se conserva. Si tienes varios iPhone, hazlo en cada uno.'),
      copiaMac(),
    ];
  }

  function pasoScript() {
    return [
      h('div', { key: 't', className: 'wp-t' }, 'Pon el script en tu iPhone'),
      h('div', { key: 'q', className: 'wp-qr' },
        h('div', { className: 'wp-cod' }, h(CodigoQR, { texto: GUIA_SCRIPT, modulo: 3, etiqueta: 'Código QR que abre la guía en el iPhone' })),
        h(Instrucciones, { lista: [
          ['Instala ', b('Scriptable'), ' desde la App Store. Es gratis y pide iOS 17 o posterior.'],
          ['Apunta la ', b('Cámara'), ' a este código: abre la guía en el iPhone, con el script para copiar.'],
          ['En Scriptable toca ', b('+'), ', pega el script y cambia su nombre, arriba, por ', nombreScript(), '.'],
        ] })),
      h('div', { key: 'n', className: 'aviso aviso-ambar wp-nota' }, 'El nombre debe ser exactamente ', nombreScript(), ', sin espacios: con otro, el código del siguiente paso no lo abre.'),
      copiaMac(),
    ];
  }

  function datosAMano() {
    return h('div', null,
      datosDelWidget(props.conexion, nuevo.token).map(function (d) {
        return h('div', { key: d.nombre, className: 'wg-dato' },
          h('span', { className: 'suave' }, d.nombre),
          h('span', { className: 'codigo wg-cod' }, d.valor),
          h('button', { className: 'btn' + (d.principal ? ' btn-verde' : ''), 'aria-label': 'Copiar ' + d.nombre, onClick: function () { copiar(d.valor, d.aviso); } }, h(Ico, { name: 'copy', size: 14 }), 'Copiar'));
      }),
      h('div', { className: 'suave wp-nota', style: { marginTop: 8 } }, 'En el iPhone, toca ', nombreScript(), ' en Scriptable: te pide estos tres datos, en este orden. ',
        esMac() ? 'Copia aquí y pega allá: con la misma cuenta de Apple, tu Mac y tu iPhone comparten lo que copias.'
          : ['Para llevarlos de Windows al iPhone, entra a ', b('icloud.com'), ' en esta PC, pégalos en una nota, ábrela en el iPhone y ', b('bórrala al terminar'), '. No los mandes por un chat.']));
  }
  function pasoConectar() {
    if (!nuevo) return [
      h('div', { key: 't', className: 'wp-t' }, 'Conecta tu iPhone'),
      h('div', { key: 's', className: 'suave', style: { fontSize: 13, lineHeight: 1.55 } }, 'Ponle un nombre para reconocerlo después. La app crea un token solo para él: si pierdes el teléfono, lo revocas sin tocar nada más.'),
      h('div', { key: 'f', style: { display: 'flex', gap: 8 } },
        h('input', { className: 'inp', placeholder: 'Nombre (p. ej. iPhone de casa)', 'aria-label': 'Nombre del iPhone', maxLength: 60, autoFocus: true, value: nombre,
          onChange: function (e) { setNombre(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter') crear(); } }),
        h('button', { className: 'btn btn-verde', style: { whiteSpace: 'nowrap' }, onClick: crear, disabled: enviando }, h(Ico, { name: 'key', size: 14 }), 'Crear')),
    ];
    var titulo = h('div', { key: 't', className: 'wp-t' }, 'Conecta «' + nuevo.nombre + '»');
    if (leyo) return [titulo, h(Espera, { key: 'e', listo: '«' + nuevo.nombre + '» ya está conectado y leyó tu resumen.' }), h('div', { key: 'n', className: 'suave', style: { fontSize: 13 } }, 'Falta ponerlo en la pantalla de inicio.')];
    var direccion = direccionQR(props.conexion, nuevo.token);
    var espera = h(Espera, { key: 'e', texto: 'Esperando a tu iPhone…' });
    if (!direccion) return [titulo, h('div', { key: 'm' }, datosAMano()), espera];
    return [
      titulo,
      h('div', { key: 'q', className: 'wp-qr' },
        visible ? h('div', { className: 'wp-cod' }, h(CodigoQR, { texto: direccion, modulo: 4, etiqueta: 'Código QR para conectar el iPhone' }))
          // Tapado: el dibujo borroso es el de la guia, no el del token.
          : h('div', { className: 'wp-cod tapado' }, h(CodigoQR, { texto: GUIA_SCRIPT, modulo: 5, etiqueta: 'Código oculto' }),
            h('button', { className: 'btn btn-verde', onClick: function () { setVisible(true); } }, 'Mostrar')),
        h('div', null,
          h(Instrucciones, { lista: [
            ['Abre la ', b('Cámara'), ' del iPhone y apunta al código.'],
            ['Toca ', b('Abrir en Scriptable'), '.'],
            ['El iPhone pregunta si quieres conectarlo: toca ', b('Conectar'), '.'],
          ] }),
          h('div', { className: 'aviso aviso-ambar wp-nota', style: { marginTop: 12 } }, 'Este código es como una contraseña: no le tomes captura ni lo compartas. No se vuelve a mostrar.'))),
      espera,
      h('div', { key: 'm', className: 'wp-detalle' },
        h('button', { className: 'plegable', 'aria-expanded': aMano ? 'true' : 'false', onClick: function () { setAMano(!aMano); } },
          h('span', { className: 'chevron' + (aMano ? ' abierto' : '') }, h(Ico, { name: 'chevdown', size: 14 })), '¿No funciona la cámara? Pasa los datos a mano'),
        aMano ? h('div', { style: { marginTop: 10 } }, datosAMano()) : null),
    ];
  }

  function pasoWidget() {
    return [
      h('div', { key: 't', className: 'wp-t' }, 'Ponlo en la pantalla de inicio'),
      h('div', { key: 'i', style: { display: 'flex', gap: 18, alignItems: 'center' } },
        h(Instrucciones, { style: { flex: 1 }, lista: [
          ['Mantén pulsado un espacio vacío de la pantalla de inicio y toca ', b('Editar › Agregar widget'), '.'],
          ['Busca ', b('Scriptable'), ' y elige el tamaño ', b('grande'), '.'],
          ['Mantén pulsado el widget, toca ', b('Editar widget'), ' y en ', b('Script'), ' elige ', nombreScript(), '.'],
        ] }),
        h(VistaPreviaWidget)),
      nuevo ? h(Espera, { key: 'e', listo: leyo ? '«' + nuevo.nombre + '» ya leyó tu resumen. ¡Listo!' : null, texto: 'Esperando la primera lectura de «' + nuevo.nombre + '»…' }) : null,
      h('div', { key: 'n', className: 'tenue wp-nota' }, 'El iPhone decide cada cuánto se actualiza: suele ser cada 15 minutos o más, y de noche casi no lo hace.'),
    ];
  }

  var puede = cual === 'Supabase' ? baseLista : cual === 'Conectar' ? !!nuevo : true;
  var ultimo = paso === PASOS_AQUI.length - 1;
  function hecho(i) {
    var n = PASOS_AQUI[i];
    return i < paso || (n === 'Supabase' && baseLista) || (n === 'Conectar' && leyo) || (n === 'Widget' && leyo && ultimo);
  }
  var dibuja = { Supabase: pasoSupabase, Script: props.actualizar ? pasoScriptNuevo : pasoScript, Conectar: pasoConectar, Widget: pasoWidget };

  return h('div', null,
    h(Modal, { titulo: h('span', { style: { display: 'flex', gap: 8, alignItems: 'center' } }, h(Ico, { name: 'movil', size: 16, color: 'var(--green)' }), props.actualizar ? 'Actualizar el widget' : 'Widget del iPhone'), ancho: 620, onClose: cerrar },
      h('div', { className: 'pasos', style: { marginBottom: 0 } }, PASOS_AQUI.map(function (n, i) {
        return h('span', { key: n, className: 'paso' + (i === paso ? ' actual' : hecho(i) ? ' hecho' : ''), 'aria-current': i === paso ? 'step' : undefined },
          hecho(i) ? h(Ico, { name: 'check', size: 11, sw: 3 }) : (i + 1) + '.', ' ' + n);
      })),
      dibuja[cual](),
      h('div', { className: 'wp-pie' },
        paso > primero ? h('button', { className: 'btn', onClick: function () { setPaso(paso - 1); } }, 'Atrás')
          : h('a', { className: 'btn-enlace', href: props.actualizar ? GUIA_ACTUALIZAR : GUIA, target: '_blank', rel: 'noopener noreferrer' }, 'Ver la guía completa'),
        ultimo ? h('button', { className: 'btn btn-verde', disabled: !puede, onClick: cerrar }, esperaIphone ? 'Cerrar y seguir después' : 'Terminar')
          : h('button', { className: 'btn btn-verde', disabled: !puede, onClick: function () { setPaso(paso + 1); } }, 'Siguiente'))),
    cerrando ? h(Confirmar, { titulo: 'Cerrar sin conectar', icono: 'alert', textoBoton: 'Cerrar',
      mensaje: h('span', null, h('b', null, '«' + nuevo.nombre + '»'), ' todavía no leyó tu resumen y su código no se vuelve a mostrar. Si no llegaste a escanearlo, revoca ese token y agrega el iPhone de nuevo.'),
      onClose: function () { setCerrando(false); }, onConfirmar: props.onClose }) : null);
}
