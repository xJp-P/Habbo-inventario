// public/js/core/widget.js — el widget del iPhone (Ajustes › «Widget del iPhone»), sin interfaz.
//
// datosDelWidget: los tres datos que pide el widget, con SUS nombres y en SU orden (los fijo el
// dueño el 24-12-2026): quien los copia va llenando el widget de arriba abajo. No cambiarlos aqui
// sin cambiarlos alla (scripts/widget/HabboInventario.js). direccionQR: los mismos tres, para el
// codigo QR. estadoToken: que se dice de cada token. estadoTarjeta: que muestra la tarjeta.
// Funciones puras, sin React: las prueba scripts/verificar.js.

import { fmtHace, fmtD } from './format.js';
import { hoyDe } from './historial.js';

var DIA_MS = 86400000;

// Con otro nombre en Scriptable, el codigo QR no encuentra el script.
export var NOMBRE_SCRIPT = 'HabboInventario';
export var GUIA = 'https://github.com/xJp-P/Habbo-inventario/blob/main/docs/WIDGET-IPHONE.md';
export var GUIA_SCRIPT = GUIA + '#paso-2-el-script';

// conexion: /api/sniper/conexion. Sin direccion o clave (el demo), esos no salen.
export function datosDelWidget(conexion, token) {
  return [
    { nombre: 'Dirección del proyecto', valor: conexion && conexion.url_proyecto, aviso: 'Dirección del proyecto copiada' },
    { nombre: 'Clave pública', valor: conexion && conexion.clave_publica, aviso: 'Clave pública copiada' },
    { nombre: 'Token del widget', valor: token, aviso: 'Token del widget copiado', principal: true },
  ].filter(function (d) { return d.valor; });
}

// «abc123.supabase.co», o null si el proyecto vive en otra direccion: el widget no la acepta.
function proyecto(conexion) {
  var m = /^https:\/\/([a-z0-9-]+\.supabase\.co)\/*$/i.exec(String((conexion && conexion.url_proyecto) || '').trim());
  return m ? m[1].toLowerCase() : null;
}

// La direccion del codigo QR: la camara del iPhone abre Scriptable, que corre el script con los
// tres datos. LLEVA EL TOKEN: solo vive en la memoria de la ventana; nunca se guarda, se registra
// ni se envia. Con el esquema scriptable:/// y no con la direccion https de Scriptable: si la app
// no esta instalada, esa abriria una pagina web y el token viajaria a un servidor ajeno.
export function direccionQR(conexion, token) {
  var donde = proyecto(conexion); var clave = conexion && conexion.clave_publica;
  if (!donde || !clave || !token) return null;
  return 'scriptable:///run/' + NOMBRE_SCRIPT + '?url=' + encodeURIComponent(donde) + '&clave=' + encodeURIComponent(clave) + '&token=' + encodeURIComponent(token);
}

// vivo: leyo en las ultimas 24 h (iOS decide cuando refresca un widget; de noche casi no lo hace).
// `creado` con el dia local: de noche en America, el de la base (UTC) ya es el siguiente.
export function estadoToken(t, ahora) {
  var creado = 'creado el ' + fmtD(hoyDe(Date.parse(t.creado_en)));
  if (t.revocado) return { texto: 'Ya no puede leer nada', vivo: false, creado: creado };
  if (!t.ultimo_uso) return { texto: 'Todavía no lo ha usado', vivo: false, creado: creado };
  return { texto: 'Leyó tu resumen ' + fmtHace(t.ultimo_uso), vivo: ahora - Date.parse(t.ultimo_uso) < DIA_MS, creado: creado };
}

// Que muestra la tarjeta. widget: /api/widget/tokens, o { fallo: true } si no se pudo leer.
//   en_uso         hay algun token, activo o revocado
//   demo           la base vive en este equipo: el iPhone no puede leerla
//   incompatible   el proyecto no esta en supabase.co
//   sin_migracion  falta la migracion 26 (opcional) · sin_tokens: ya esta, falta el iPhone
export function estadoTarjeta(widget, conexion) {
  if (conexion && conexion.demo) return 'demo';
  if (widget && widget.fallo) return 'fallo';
  if (!widget || !conexion) return 'cargando';
  if ((widget.tokens || []).length) return 'en_uso';
  if (!proyecto(conexion)) return 'incompatible';
  return widget.disponible ? 'sin_tokens' : 'sin_migracion';
}

// ¿Hay algun token que el iPhone aun no uso? La tarjeta sigue mirando hasta que lea.
export function esperandoUso(tokens) {
  return (tokens || []).some(function (t) { return !t.revocado && !t.ultimo_uso; });
}
