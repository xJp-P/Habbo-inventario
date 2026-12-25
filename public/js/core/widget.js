// public/js/core/widget.js — la tarjeta «Widget del iPhone» de Ajustes, sin interfaz (v2.3.0).
//
// datosDelWidget: los tres datos que pide el widget, con SUS nombres y en SU orden (los fijo el
// dueño el 24-12-2026): quien los copia va llenando el widget de arriba abajo. No cambiarlos aqui
// sin cambiarlos alla. estadoToken: que se dice de cada token.
// Funciones puras, sin React: las prueba scripts/verificar.js.

import { fmtHace, fmtD } from './format.js';
import { hoyDe } from './historial.js';

var DIA_MS = 86400000;

// conexion: /api/sniper/conexion. Sin direccion o clave (el demo), esos no salen.
export function datosDelWidget(conexion, token) {
  return [
    { nombre: 'Dirección del proyecto', valor: conexion && conexion.url_proyecto, aviso: 'Dirección del proyecto copiada' },
    { nombre: 'Clave pública', valor: conexion && conexion.clave_publica, aviso: 'Clave pública copiada' },
    { nombre: 'Token del widget', valor: token, aviso: 'Token del widget copiado', principal: true },
  ].filter(function (d) { return d.valor; });
}

// vivo: leyo en las ultimas 24 h (iOS decide cuando refresca un widget; de noche casi no lo hace).
// `creado` con el dia local: de noche en America, el de la base (UTC) ya es el siguiente.
export function estadoToken(t, ahora) {
  var creado = 'creado el ' + fmtD(hoyDe(Date.parse(t.creado_en)));
  if (t.revocado) return { texto: 'Ya no puede leer nada', vivo: false, creado: creado };
  if (!t.ultimo_uso) return { texto: 'Todavía no lo ha usado', vivo: false, creado: creado };
  return { texto: 'Leyó tu resumen ' + fmtHace(t.ultimo_uso), vivo: ahora - Date.parse(t.ultimo_uso) < DIA_MS, creado: creado };
}

// ¿Sale la tarjeta en Ajustes? Solo si este Supabase tiene algun token del widget, activo o
// revocado (decision del dueño, 24-12-2026): los demas usuarios no tienen ninguno y ven Ajustes
// como siempre. El primero se crea con scripts/widget/1-crear-token.sql. datos: /api/widget/tokens.
export function mostrarTarjeta(datos) {
  return !!(datos && datos.disponible && datos.tokens && datos.tokens.length);
}

// ¿Hay algun token que el iPhone aun no uso? La tarjeta sigue mirando hasta que lea.
export function esperandoUso(tokens) {
  return (tokens || []).some(function (t) { return !t.revocado && !t.ultimo_uso; });
}
