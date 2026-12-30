// backend/services/instalacion.js — lo que usa el asistente de configuracion: la lista de
// migraciones de supabase/migrations, su SQL (para copiarlo desde la app al SQL Editor)
// y cuales estan instaladas en el proyecto de Supabase del usuario.
//
// DETECCION SIN CLAVE SECRETA: cada migracion deja algo propio (una funcion o una
// columna) y se consulta con la clave publica y un cliente SIN sesion (rol anon):
//   - no existe  -> PGRST202 (funcion, en Supabase) · 42883 (funcion, en Postgres)
//                   42703 / PGRST204 (columna) · PGRST205 / 42P01 (tabla o vista:
//                   un proyecto recien creado no tiene ninguna)          => falta
//   - existe     -> 42501 permiso denegado (las funciones de la app estan cerradas a
//                   anon) o un error propio de la funcion (PTxxx)       => instalada
//   - otra cosa  -> clave o URL mal, proyecto pausado, sin internet     => no se sabe
// Como anon no puede ejecutar las funciones de la app, las sondas nunca escriben nada;
// las funciones del sniper y del widget que anon si ejecuta reciben un token invalido y cortan.
//
// Cada migracion nueva DEBE sumar aqui su sonda (en MIGRACIONES o, si la app no la necesita, en
// OPCIONALES): `npm run verificar` lo exige.

const fs = require('fs');
const path = require('path');
const { ClientError } = require('../core/util');

const DIR_MIGRACIONES = path.join(__dirname, '..', '..', 'supabase', 'migrations');
const DIR_LIMPIEZA = path.join(__dirname, '..', '..', 'scripts', 'limpiar-fantasmas');
const LIMPIEZA = ['1-revisar.sql', '2-limpiar.sql', '3-deshacer.sql'];
const SCRIPT_WIDGET = path.join(__dirname, '..', '..', 'scripts', 'widget', 'HabboInventario.js');
const TOKEN_SONDA = 'hbi_sonda_del_asistente';

const funcion = (nombre, args) => (c) => c.rpc(nombre, args);
const columna = (tabla, col) => (c) => c.from(tabla).select(col).limit(0);

const MIGRACIONES = [
  { archivo: '20260927000000_esquema_inicial.sql', titulo: 'Tablas, vistas, seguridad por filas y tokens del sniper', sonda: funcion('estado_sniper', { p_token: TOKEN_SONDA }) },
  { archivo: '20260928000000_eventos_sniper.sql', titulo: 'Eventos del Sniper: compra, publicar y recuperar', sonda: funcion('registrar_eventos_sniper', { token_sniper: TOKEN_SONDA, eventos: [] }) },
  { archivo: '20260929000000_precio_lista_y_comision.sql', titulo: 'Comisión del mercadillo y precio de lista', sonda: funcion('comision_mercadillo', { p: 100 }) },
  { archivo: '20260930000000_venta_neta_mercadillo.sql', titulo: 'Las ventas en el mercadillo guardan el neto', sonda: columna('compras', 'comision_venta') },
  { archivo: '20261001000000_publicacion_manual.sql', titulo: 'Publicar y retirar a mano', sonda: funcion('retirar_lote', { p_id: -1 }) },
  { archivo: '20261002000000_publicar_furni.sql', titulo: 'Publicar un furni completo', sonda: funcion('publicar_furni', { p_furni_id: -1 }) },
  { archivo: '20261003000000_vender_retirar_furni.sql', titulo: 'Vendido y Retirar desde el Mercadillo', sonda: funcion('retirar_furni', { p_furni_id: -1 }) },
  { archivo: '20261004000000_venta_en_mano.sql', titulo: 'Ventas manuales (tradeos y otros kekos)', sonda: funcion('vender_en_mano', { p_furni_id: -1, p_cantidad: 1, p_precio: 1 }) },
  { archivo: '20261005000000_sin_precio_de_referencia.sql', titulo: 'Lo que está en mano solo tiene costo', sonda: columna('v_furnis', 'costo_publicado_cr') },
  { archivo: '20261006000000_numero_ltd.sql', titulo: 'Número de serie de los LTD', sonda: funcion('asignar_ltd', { p_id: -1, p_numero: 1 }) },
  { archivo: '20261007000000_auditoria_inventario.sql', titulo: 'Auditoría del inventario de Habbo (por keko)', sonda: funcion('auditoria_inventario', { p_keko: 'sonda' }) },
  { archivo: '20261008000000_kekos_manuales.sql', titulo: 'Kekos manuales (bodegas y kekos sin Sniper)', sonda: funcion('listar_kekos', {}) },
  { archivo: '20261009000000_costos_auditoria.sql', titulo: 'Costos del Sniper en la auditoría', sonda: funcion('_costo_auditoria', { o: {}, p_cantidad: 1 }) },
  { archivo: '20261010000000_costos_por_tramo.sql', titulo: 'Costos por tramo en la auditoría (un costo por lote)', sonda: funcion('_tramos_foto', { x: {} }) },
  { archivo: '20261011000000_inventario_en_vivo.sql', titulo: 'El inventario del Sniper llega al instante (avisos de la auditoría)', sonda: funcion('auditoria_en_vivo', {}) },
  { archivo: '20261012000000_limpieza_tokens.sql', titulo: 'Eliminar tokens con limpieza profunda de su keko', sonda: funcion('vista_limpieza_tokens', { p_ids: [0] }) },
  { archivo: '20261013000000_origen_con_evidencia.sql', titulo: 'Auditoría: «Vinieron de otro keko» solo con evidencia', sonda: funcion('_unidades_en_fotos', { p_propietario: '00000000-0000-0000-0000-000000000000', p_excepto: '' }) },
  { archivo: '20261014000000_inventario_por_keko.sql', titulo: 'Inventario y Mercadillo por keko (cada acción en su keko)', sonda: funcion('publicar_furni', { p_furni_id: -1, p_sin_keko: false }) },
  { archivo: '20261015000000_ventas_sniper.sql', titulo: 'Ventas del Sniper (y las que quedan por asignar)', sonda: funcion('descartar_venta_por_asignar', { p_id: -1 }) },
  { archivo: '20261016000000_hora_ventas_manuales.sql', titulo: 'La hora de las ventas que registras a mano (Historial de ventas)', sonda: funcion('vender_lote', { p_id: -1, p_vendido_en: '2026-01-01T00:00:00Z' }) },
  { archivo: '20261017000000_regreso_mercadillo.sql', titulo: 'Los furnis que vuelven del Mercadillo (ofertas caducadas)', sonda: funcion('devolver_del_mercadillo', { p_keko: 'sonda', p_furni_id: -1 }) },
  { archivo: '20261018000000_precio_kekos_manuales.sql', titulo: 'Cambiar el precio de lo publicado en un keko manual', sonda: funcion('cambiar_precio_lista', { p_furni_id: -1, p_keko: 'sonda', p_precio_lista: 1, p_moneda_lista: 'creditos', p_precio_nuevo: 2 }) },
  { archivo: '20261019000000_publicar_lo_caducado.sql', titulo: 'El Sniper vuelve a publicar lo que caducó en el Mercadillo', sonda: funcion('oferta_caducada_en', { p_publicado_en: '2026-01-01T00:00:00Z', p_momento: '2026-01-09T00:00:00Z' }) },
  { archivo: '20261020000000_foto_mercadillo.sql', titulo: 'La foto del Mercadillo que envía el Sniper (en observación)', sonda: funcion('auditoria_mercadillo', { p_keko: 'sonda' }) },
  { archivo: '20261021000000_auditoria_con_mercadillo.sql', titulo: 'La Auditoría con el Mercadillo y sus botones', sonda: funcion('auditoria_con_mercadillo', { p_keko: 'sonda' }) },
];

// Las que la app NO necesita (v2.3.0, decision del dueño): ni se cuentan, ni se piden, ni salen
// en el asistente o en el aviso ambar; sin ellas no falta ninguna funcion. La del widget se copia
// desde su propia tarjeta de Ajustes. Una migracion nueva
// obligatoria nunca puede exigir una de estas: comprueba la ultima de MIGRACIONES.
const OPCIONALES = [
  { archivo: '20261022000000_resumen_widget.sql', titulo: 'El resumen para el widget del iPhone (token de solo lectura)', sonda: funcion('resumen_widget', { p_token: TOKEN_SONDA, p_zona: 'UTC' }) },
  { archivo: '20261023000000_periodos_widget.sql', titulo: 'Los períodos del widget del iPhone (Todo y su historia)', sonda: funcion('_dias_por_tramo_widget', { p_desde: '2026-01-01', p_hasta: '2026-01-01' }) },
];

const FALTA = new Set(['PGRST202', '42883', '42703', 'PGRST204', 'PGRST205', '42P01']);

// 'si' | 'no' | { error } para la respuesta de una sonda.
function interpretar(r) {
  if (!r.error) return 'si';
  const codigo = String(r.error.code || '');
  if (FALTA.has(codigo)) return 'no';
  if (codigo === '42501' || /^P[T0-9]\d{3}$/.test(codigo)) return 'si';
  return { error: r.error.message || codigo || 'sin respuesta' };
}

function mensajeSinRespuesta(detalle) {
  if (/api key|apikey|jwt/i.test(detalle)) return 'Supabase no aceptó la clave pública. Revisa que sea la de este proyecto.';
  if (/invalid path|no route matched/i.test(detalle)) return 'La URL del proyecto no es correcta: usa solo la dirección base, por ejemplo https://abcd1234.supabase.co.';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|getaddrinfo/i.test(detalle)) return 'No se pudo contactar tu proyecto de Supabase. Revisa la URL, tu internet o si el proyecto está pausado.';
  return 'No se pudo comprobar la base de datos: ' + detalle;
}

function crearServicioInstalacion() {
  function listar() {
    return MIGRACIONES.map((m, i) => ({ numero: i + 1, archivo: m.archivo, titulo: m.titulo }));
  }

  function leerSql(archivo) {
    const m = [...MIGRACIONES, ...OPCIONALES].find((x) => x.archivo === archivo);
    if (!m) throw new ClientError('Esa migración no existe.', 404);
    return { archivo: m.archivo, sql: fs.readFileSync(path.join(DIR_MIGRACIONES, m.archivo), 'utf8') };
  }

  // Consulta todas las sondas a la vez con un cliente SIN sesion.
  async function comprobar(clienteAnon) {
    const respuestas = await Promise.all(MIGRACIONES.map(async (m) => {
      try { return interpretar(await m.sonda(clienteAnon)); } catch (e) { return { error: e.message }; }
    }));
    const dudosa = respuestas.find((r) => typeof r === 'object');
    if (dudosa) {
      return { migraciones: listar().map((m) => ({ ...m, instalada: null })), instaladas: 0, total: MIGRACIONES.length, completa: false, siguiente: null, error: mensajeSinRespuesta(dudosa.error) };
    }
    // Cada migracion exige la anterior: si una esta, todas las previas tambien.
    const ultima = respuestas.lastIndexOf('si');
    const migraciones = listar().map((m, i) => ({ ...m, instalada: i <= ultima }));
    const instaladas = ultima + 1;
    return {
      migraciones,
      instaladas,
      total: MIGRACIONES.length,
      completa: instaladas === MIGRACIONES.length,
      siguiente: instaladas < MIGRACIONES.length ? MIGRACIONES[instaladas].archivo : null,
      error: null,
    };
  }

  // Los SQL de un solo uso que limpian los furnis fantasma de antes de la 1.10.0 (v1.10.1): la
  // ventana del aviso los copia para el SQL Editor. Solo estos tres (van en el instalador).
  function leerLimpieza(archivo) {
    if (!LIMPIEZA.includes(archivo)) throw new ClientError('Ese archivo no existe.', 404);
    return { archivo, sql: fs.readFileSync(path.join(DIR_LIMPIEZA, archivo), 'utf8') };
  }

  // El script del widget del iPhone (Scriptable), para copiarlo desde un Mac. No trae datos de nadie.
  function leerScriptWidget() { return { script: fs.readFileSync(SCRIPT_WIDGET, 'utf8') }; }

  return { listar, leerSql, leerLimpieza, leerScriptWidget, comprobar };
}

module.exports = { crearServicioInstalacion, MIGRACIONES, OPCIONALES, DIR_MIGRACIONES };
