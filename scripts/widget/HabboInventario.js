// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: green; icon-glyph: shopping-cart;

// Habbo Inventario, widget público para Scriptable. Versión 1.2.0
const VERSION = "1.2.0";
// Muestra el resumen de Habbo Inventario y de tus kekos. Está pensado para el tamaño grande; en mediano sale solo el resumen.
//
// Este archivo no trae ningún dato de nadie. La primera vez que lo abres te pide tres datos: la dirección de tu proyecto
// de Supabase, su clave pública y el token del widget. Se guardan en el llavero (Keychain) de este iPhone, nunca aquí.
// Tu proyecto de Supabase debe tener la función resumen_widget.
//
// Direcciones de internet que consulta:
//   1. La de tu proyecto de Supabase, en /rest/v1/rpc/resumen_widget. Recibe la clave pública, el token y tu zona horaria.
//   2. https://www.habbo.es/api/public/users, para saber si un keko está conectado. Recibe solo el nombre del keko.
//   3. https://www.habbo.es/habbo-imaging/avatarimage, para bajar su cabeza. Recibe solo el nombre del keko.
const CADA = 15, MIN = 60000, ahora = new Date();
// Cada color trae dos versiones: Plomo, claro, y Grafito, oscuro. El widget va siempre en Grafito;
// con false sigue al iPhone: Plomo en modo claro y Grafito en modo oscuro.
const SIEMPRE_OSCURO = true;
const par = (claro, oscuro, a = 1) => SIEMPRE_OSCURO ? new Color(oscuro, a) : Color.dynamic(new Color(claro, a), new Color(oscuro, a));
const FONDO = par("#E0E2E3", "#282828"), TINTA = par("#212325", "#ECEBE8"), GRIS = par("#474B4E", "#B8B7B2"), TENUE = par("#4F5356", "#A09F9A"), VERDE = par("#215737", "#8EC99B"), SUAVE = par("#215737", "#8EC99B", 0.45), ROJO = par("#8A352B", "#DE9A8E"), AMBAR = par("#694A10", "#D6B880");
const PUBLICADO = par("#54478C", "#ACA0DA"), MANO = par("#7B7F82", "#7D7C76"), CIRCULO = par("#EBEDEE", "#343434"), LINEA = par("#BFC2C4", "#363636");
const N = n => Font.systemFont(n), S = n => Font.semiboldSystemFont(n), B = n => Font.boldSystemFont(n), dos = n => String(n).padStart(2, "0");

// ---------- Datos guardados en el llavero ----------
const ID = "habbo-inventario-publico", leer = k => Keychain.contains(ID + "." + k) ? Keychain.get(ID + "." + k) : "", listo = () => ["url", "clave", "token"].every(k => leer(k));
const revisar = {
  url: t => { const m = t.match(/^(?:https:\/\/)?([a-z0-9-]+\.supabase\.co)(?:\/.*)?$/i); return m ? { v: "https://" + m[1].toLowerCase() } : { mal: "La dirección debe ser como https://abc123.supabase.co" }; },
  clave: t => {   // Solo la pública: con la secreta, quien tuviera este iPhone podría leer y cambiar toda la base.
    if (/^sb_publishable_\S+$/.test(t)) return { v: t };
    let rol = /^sb_secret_/.test(t) ? "service_role" : ""; try { const p = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); rol = rol || JSON.parse(Data.fromBase64String(p + "=".repeat((4 - p.length % 4) % 4)).toRawString()).role; } catch (e) {}
    return rol === "anon" ? { v: t } : { mal: rol === "service_role" ? "Esa es la clave secreta y no se debe usar aquí. Copia la pública." : "Esa no parece la clave pública de Supabase." };
  },
  token: t => /^\S{16,}$/.test(t) ? { v: t } : { mal: "El token está incompleto o tiene espacios." },
};
async function aviso(titulo, detalle) { const a = new Alert(); a.title = titulo; a.message = detalle; a.addAction("Listo"); await a.presentAlert(); }
// Los tres datos se guardan juntos: nunca se mezclan los de dos proyectos.
function conectar(n) {
  if (["url", "token"].some(k => n[k] && n[k] !== leer(k))) {   // lo guardado era de la conexión anterior, también las cabezas de sus kekos
    for (const c in memoria.cabezas) { const f = ruta(ID + "-" + encodeURIComponent(c) + ".png"); if (fm.fileExists(f)) fm.remove(f); }
    delete memoria.datos; delete memoria.cabezas; delete memoria.estados; guardar();
  }
  for (const k in n) Keychain.set(ID + "." + k, n[k]);
}
async function pedirDatos() {
  const campos = [["url", "Dirección del proyecto"], ["clave", "Clave pública"], ["token", "Token del widget"]], nuevos = {};
  const tiene = k => nuevos[k] || !(nuevos.url && nuevos.url !== leer("url")) && leer(k);   // con otra dirección, lo guardado ya no vale
  for (;;) {
    const a = new Alert(); a.title = "Conectar con Habbo Inventario"; a.message = "Pega los tres datos. Se guardan solo en este iPhone." + (listo() ? " Lo que dejes vacío no cambia, salvo que cambies la dirección." : "");
    for (const [k, n] of campos) k === "url" ? a.addTextField(n, "") : a.addSecureTextField(n + (tiene(k) ? " (guardada)" : ""), "");
    a.addAction("Guardar"); a.addCancelAction("Cancelar"); if (await a.presentAlert() < 0) return false;
    const fallos = []; campos.forEach(([k, n], i) => { const t = a.textFieldValue(i).trim(); if (!t) { if (!tiene(k)) fallos.push("Falta: " + n + "."); return; } const r = revisar[k](t); if (!r.v) { fallos.push(r.mal); return; }
      const antes = nuevos.url || leer("url"); if (k === "url" && antes && r.v !== antes) { delete nuevos.clave; delete nuevos.token; }   // eran de la otra dirección
      nuevos[k] = r.v; });
    if (!fallos.length) { conectar(nuevos); return true; } await aviso("Falta corregir algo", fallos.join("\n"));
  }
}
// El código QR de la app abre scriptable:///run/HabboInventario?url=…&clave=…&token=…
// null: se abrió sin código. true: conectado. false: no se guardó nada.
async function desdeQR() {
  const q = args.queryParameters || {}, n = {}, campos = ["url", "clave", "token"]; if (!campos.some(k => q[k] != null)) return null;
  for (const k of campos) { const r = revisar[k](String(q[k] || "").trim()); if (!r.v) { await aviso("Este código no sirve", "Crea uno nuevo en la app: Ajustes › Widget del iPhone."); return false; } n[k] = r.v; }
  if (campos.every(k => leer(k) === n[k])) return true;
  const a = new Alert(); a.title = listo() ? "¿Cambiar la conexión?" : "¿Conectar este iPhone?";
  a.message = "El widget leerá los datos de:\n" + n.url.slice(8) + (listo() ? "\n\nReemplaza la conexión que ya tienes." : "") + "\n\nAcepta solo si acabas de escanear el código en tu app Habbo Inventario.";
  a.addAction("Conectar"); a.addCancelAction("Cancelar"); if (await a.presentAlert() !== 0) return false;
  conectar(n); return true;
}

// ---------- Lectura ----------
const fm = FileManager.local(), ruta = n => fm.joinPath(fm.libraryDirectory(), n), MEMORIA = ruta(ID + ".json");
const memoria = (() => { try { return fm.fileExists(MEMORIA) ? JSON.parse(fm.readString(MEMORIA)) : {}; } catch (e) { return {}; } })(), guardar = () => fm.writeString(MEMORIA, JSON.stringify(memoria));
const ERRORES = { red: "Sin conexión por ahora", servidor: "Supabase no respondió", clave: "La clave pública no es válida", token: "El token no es válido o se revocó", funcion: "Falta la función resumen_widget en Supabase", formato: "La app envió un formato distinto", zona: "Supabase no reconoció tu zona horaria" };
async function pedirResumen() {
  const r = new Request(leer("url") + "/rest/v1/rpc/resumen_widget"); r.method = "POST"; r.timeoutInterval = 15; r.headers = { apikey: leer("clave"), "Content-Type": "application/json" };
  r.body = JSON.stringify({ p_token: leer("token"), p_zona: Intl.DateTimeFormat().resolvedOptions().timeZone });
  let d; try { d = await r.loadJSON(); } catch (e) { return r.response && r.response.statusCode ? "servidor" : "red"; }
  const c = r.response.statusCode; if (c === 401 || c === 403) return d && d.code === "PT401" ? "token" : "clave"; if (c === 404) return "funcion"; if (d && d.code === "PT400") return "zona"; if (c !== 200) return "servidor";
  if (!d || d.v !== 1 || !d.capital || !d.realizado || !Array.isArray(d.por_dia)) return "formato";
  d.kekos = d.kekos || []; d.snipers = d.snipers || []; memoria.datos = d; guardar(); return "";
}
const LIMITE = 12, deHabbo = (que, k) => { const r = new Request("https://www.habbo.es/" + que + encodeURIComponent(k.nombre)); r.timeoutInterval = 8; return r; };
// «enLinea»: true, false, o null si Habbo no responde o el perfil está oculto.
async function verKeko(k) {
  k.enLinea = null; k.ultimaVez = null;
  try { const u = await deHabbo("api/public/users?name=", k).loadJSON(); if (!u || !u.name) return; respuestas++; k.figura = u.figureString; k.enLinea = u.online === true ? true : u.online === false && u.profileVisible !== false ? false : null; const t = new Date(String(u.lastAccessTime || "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2")); if (!isNaN(t)) k.ultimaVez = t.toISOString(); } catch (e) { console.log("Habbo.es: " + e); }
}
// La cabeza se baja una vez y se guarda; solo se vuelve a bajar si el keko cambió de ropa.
async function verCabeza(k) {
  const clave = k.nombre.trim().toLowerCase(), archivo = ruta(ID + "-" + encodeURIComponent(clave) + ".png"), c = memoria.cabezas = memoria.cabezas || {}; const hay = fm.fileExists(archivo);
  if (!hay || k.figura && c[clave] !== k.figura) try { const r = deHabbo("habbo-imaging/avatarimage?headonly=1&direction=2&head_direction=2&size=l&user=", k), im = await r.loadImage(); if (r.response.statusCode === 200) { fm.writeImage(archivo, im); c[clave] = k.figura || ""; k.imagen = im; return; } } catch (e) { console.log("Cabeza: " + e); }
  if (hay) k.imagen = fm.readImage(archivo);
}
// Con el perfil oculto Habbo.es no dice nada: entonces cuenta como activo el keko cuyo Sniper dio señal hace poco.
// Sin cambios, el Sniper avisa una vez por hora: 70 minutos es esa hora más un margen.
const SEÑAL = 70, activo = k => k.enLinea == null && !!k.ultimo_contacto && ahora - new Date(k.ultimo_contacto) <= SEÑAL * MIN, vivo = k => k.enLinea === true || activo(k);
let datos, fallo = "", respuestas = 0, kekos = [], conectados = 0, ver = [];
async function cargar() {
  const rapido = !!TOQUE && !!memoria.datos && !!memoria.estados && ahora - memoria.leido < 20 * MIN;   // al cambiar de período se usa lo recién leído
  const error = rapido ? "" : await pedirResumen(); if (error === "token") { delete memoria.datos; guardar(); }   // con el token revocado no se sigue mostrando nada
  datos = memoria.datos; if (!datos) return error;
  PERIODO = PERIODOS[memoria.periodo] !== undefined && hayPeriodo(memoria.periodo) ? memoria.periodo : "d30";
  kekos = datos.kekos.filter(k => k.nombre).map(k => ({ ...k })).sort((a, b) => b.d30.ganancia - a.d30.ganancia);
  if (rapido) { kekos.forEach(k => Object.assign(k, memoria.estados[k.nombre] || { enLinea: null })); respuestas = memoria.respuestas; }
  else { await Promise.all(kekos.slice(0, LIMITE).map(verKeko)); memoria.estados = Object.fromEntries(kekos.map(k => [k.nombre, { enLinea: k.enLinea, ultimaVez: k.ultimaVez, figura: k.figura }])); memoria.respuestas = respuestas; if (!error) memoria.leido = +ahora; }
  kekos.sort((a, b) => vivo(b) - vivo(a) || gana(b) - gana(a) || b.d30.ganancia - a.d30.ganancia); conectados = kekos.filter(vivo).length;
  ver = kekos.slice(0, CHICO ? 4 : 5); await Promise.all(ver.map(verCabeza)); guardar(); return error;
}
const dia0 = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()), diasDesde = iso => Math.round((dia0(ahora) - dia0(new Date(iso))) / 86400000), deHoy = () => diasDesde(datos.calculado_en) <= 0, HOY = () => deHoy() ? "Hoy" : "Ese día";

// ---------- Período ----------
// Se cambia con los botones de arriba, sin abrir Scriptable, y queda guardado en este iPhone.
// «Todo» sale cuando la app manda realizado.todo e historia; sin ellos el botón no aparece.
const PERIODOS = { hoy: 1, d7: 7, d30: 30, todo: 0 }, TOQUE = args.widgetAction && String(args.widgetAction.id).split(":"), hayPeriodo = p => !!datos.realizado[p] && (p !== "todo" || Array.isArray(datos.historia));
if (TOQUE && TOQUE[0] === "periodo" && Object.keys(PERIODOS).includes(TOQUE[1])) { memoria.periodo = TOQUE[1]; guardar(); }
let PERIODO = "d30"; const nombreDe = p => p === "hoy" ? HOY() : p === "todo" ? "Todo" : PERIODOS[p] + " días";
// Lo de cada keko en el período. Si la app aún no lo manda por keko, se muestra lo de hoy y así lo dice el rótulo.
const deKekos = () => kekos.some(k => k[PERIODO]) ? PERIODO : "hoy", gana = k => (k[deKekos()] || { ganancia: 0 }).ganancia;

// ---------- Números ----------
const miles = n => String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+$)/g, "."), signo = n => Math.round(n) > 0 ? "+" : Math.round(n) < 0 ? "−" : "";
const lingos = c => { const t = Math.round(Math.abs(c) / (datos.tasa || 50) * 100); return miles(Math.floor(t / 100)) + "," + dos(t % 100); };
const porciento = x => { const t = Math.round(Math.abs(x) * 1000); return miles(Math.floor(t / 10)) + "," + t % 10 + "%"; }, tono = n => Math.round(n) > 0 ? VERDE : Math.round(n) < 0 ? ROJO : TINTA;
const hora = iso => { const d = new Date(iso); return dos(d.getHours()) + ":" + dos(d.getMinutes()); }, pl = (n, uno, varios) => miles(n) + " " + (n === 1 ? uno : varios);

// ---------- Piezas ----------
function texto(en, s, fuente, color = TINTA, escala = 0.75) { const t = en.addText(String(s)); t.font = fuente; t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = escala; return t; }
function caja(en, vertical, ancho = 0, alto = 0, espacio = 0) { const s = en.addStack(); vertical ? s.layoutVertically() : s.layoutHorizontally(); s.size = new Size(ancho, alto); s.spacing = espacio; return s; }
function fila(en, espacio = 0) { const f = caja(en, false, 0, 0, espacio); f.centerAlignContent(); return f; }
function logo(en, tam) { const i = en.addImage(Image.fromData(Data.fromBase64String(ICONO()))); i.imageSize = new Size(tam, tam); return i; }
function dibujo(an, al, f) { const d = new DrawContext(); d.size = new Size(an, al); d.opaque = false; d.respectScreenScale = true; f(d); return d.getImage(); }
function poner(en, im, an, al) { const i = en.addImage(im); i.imageSize = new Size(an, al); return i; }
// Una forma lisa hecha con una caja, no con una imagen: así cambia sola entre claro y oscuro.
function forma(en, an, al, r, color) { const s = caja(en, false, an, al); s.backgroundColor = color; s.cornerRadius = r; return s; }
// Texto pequeño al lado de uno grande, apoyado en la misma línea.
function junto_a(en, grande, tam) { const s = caja(en, false); s.setPadding(0, 0, Math.round((grande - tam) * 0.24), 0); return s; }
function creditos(en, c, tam, color, conSigno) { if (tam < 20 && Math.abs(c) >= 1e6) tam = Math.round(tam * 0.85); const u = Math.max(10, Math.round(tam * 0.5)), f = caja(en, false, 0, 0, 3); f.bottomAlignContent(); texto(f, (conSigno ? signo(c) : "") + miles(c), tam > 20 ? B(tam) : S(tam), color); texto(junto_a(f, tam, u), "c", S(u), TENUE); return f; }
const enLingos = (en, c, tam, conSigno) => texto(en, (conSigno ? signo(c) : "") + lingos(c) + " L", S(tam), GRIS);
function dato(en, rotulo, c, color, conSigno) { const f = fila(en, 5); texto(f, rotulo, N(12), GRIS); creditos(f, c, 13, color, conSigno); }
const recorta = (t, n) => t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;

// ---------- Gráfica ----------
// Llena justo lo que falta. Un espacio libre ocupa siempre unos puntos en iOS y recortaría las barras altas.
const resto = (en, n) => { if (n >= 0.5) en.addSpacer(n); };
// 30 días y Todo: una barra por día, o por tramo en «Todo», con la última resaltada; las pérdidas bajan de la línea.
function barras(en, an, al, dias) {
  const v = dias.map(x => x.ganancia), alto = Math.max(0, ...v), bajo = Math.min(0, ...v), e = (al - 2) / (alto - bajo || 1), base = Math.round((al - 2) * alto / (alto - bajo || 1)) + 2, aire = v.length > 7 ? 2 : 6, f = caja(en, false, an, al, aire), w = Math.min(40, (an - aire * (v.length - 1)) / v.length);
  v.forEach((n, i) => { const h = Math.max(2, Math.round(Math.abs(n) * e)), c = caja(f, true, w, al), arriba = n < 0 ? base : Math.max(0, base - h); if (arriba) c.addSpacer(arriba); forma(c, w, h, Math.min(3, h / 2, w / 2), n === 0 ? LINEA : n < 0 ? ROJO : i === v.length - 1 ? VERDE : SUAVE); resto(c, al - arriba - h); });
  resto(f, an - v.length * w - aire * v.length);   // con pocos tramos, las barras empiezan a la izquierda
}
// Hoy y 7 días: los últimos siete días con su nombre.
function semana(en, an, al) {
  const dias = datos.por_dia.slice(-7), v = dias.map(x => x.ganancia), h = al - 14, alto = Math.max(0, ...v), bajo = Math.min(0, ...v), e = (h - 2) / (alto - bajo || 1), base = Math.round((h - 2) * alto / (alto - bajo || 1)) + 2, f = caja(en, false, an, al, 6), w = (an - 6 * (v.length - 1)) / v.length;
  v.forEach((n, i) => { const hoy = i === v.length - 1, t = Math.max(2, Math.round(Math.abs(n) * e)), c = caja(f, true, w, al), g = caja(c, true, w, h), arriba = n < 0 ? base : Math.max(0, base - t); if (arriba) g.addSpacer(arriba); forma(g, w, t, Math.min(3, t / 2), n === 0 ? LINEA : n < 0 ? ROJO : hoy ? VERDE : SUAVE); resto(g, h - arriba - t);
    c.addSpacer(2); const l = caja(c, false, w, 12); l.addSpacer(); texto(l, hoy && deHoy() ? "Hoy" : ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][new Date(dias[i].dia + "T12:00:00").getDay()], hoy ? S(10) : N(10), hoy ? TINTA : TENUE); l.addSpacer(); });
}

// ---------- Resumen ----------
// Lo que pide atención sale al lado de la cifra, y solo si existe. «Por revisar» sale en la banda del capital.
function atencion(en, cifra) {
  const partes = [], c = deHoy() ? datos.caducan_hoy.ofertas : 0, k = datos.caducadas.unidades, p = datos.por_asignar;
  if (ahora - new Date(datos.calculado_en) > 60 * MIN) partes.push("Datos de " + cuando(datos.calculado_en));
  if (k) partes.push(k + (k === 1 ? " caducada" : " caducadas")); if (c) partes.push(c + (c === 1 ? " caduca hoy" : " caducan hoy")); if (p) partes.push(p + " por asignar");
  const col = caja(en, true); col.setPadding(0, 0, Math.round((cifra - 11) * 0.24), 0);
  (partes.length ? partes.slice(0, 2) : ["Todo en orden"]).forEach(t => { const l = caja(col, false); l.addSpacer(); texto(l, t, partes.length ? S(11) : N(11), partes.length ? AMBAR : GRIS); });
}
// Un botón por período; el que se ve va marcado. Si este Scriptable no permite botones, sale solo el título.
const CABECERA = 28;
function cabecera(w) {
  const cab = caja(w, false, 0, CABECERA, 5), conBotones = typeof cab.setAction === "function"; cab.centerAlignContent(); if (!CHICO) logo(cab, 18);
  texto(cab, conBotones ? "Ganancia" : "Ganancia, " + nombreDe(PERIODO).toLowerCase(), S(12), GRIS); cab.addSpacer(); if (!conBotones) return;
  const f = fila(cab); Object.keys(PERIODOS).filter(hayPeriodo).forEach(p => {
    const b = caja(f, false, 0, CABECERA), g = caja(b, false, 0, 22), si = p === PERIODO; b.centerAlignContent(); g.centerAlignContent(); g.setPadding(0, 8, 0, 8); if (si) { g.backgroundColor = LINEA; g.cornerRadius = 11; }
    texto(g, nombreDe(p), si ? S(12) : N(12), si ? TINTA : GRIS); b.setAction("Ver " + nombreDe(p).toLowerCase(), { id: "periodo:" + p }); });
}
// Las mismas frases del Resumen de la app.
function frase(m) {
  const v = m.variacion, antes = "los " + PERIODOS[PERIODO] + " días anteriores", ayer = datos.realizado.ayer;
  if (!m.ventas && PERIODO === "todo") return ["Cuando el Sniper o tú vendan algo,", "aquí verás crecer tu ganancia."];
  const uno = !m.ventas ? "Sin ventas en este período." : pl(m.ventas, "venta", "ventas") + (m.margen == null ? "." : " con un margen del " + signo(m.margen * 1000).replace("+", "") + porciento(m.margen) + ".");
  if (PERIODO === "hoy") return deHoy() && ayer ? [uno, "Ayer: " + signo(ayer.ganancia) + miles(ayer.ganancia) + " c."] : [uno];
  if (PERIODO === "todo") return [uno, "Desde el principio."];
  if (!m.ventas || !v) return [uno]; if (v.tipo === "igual") return [uno, "Lo mismo que " + antes + "."]; if (v.tipo === "nuevo") return [uno, "En " + antes + " no hubo ganancia."];
  if (v.valor == null) return v.tipo === "baja" ? [uno, "Menos que " + antes + "."] : [uno];
  return [uno, "Un " + porciento(v.valor) + " " + (v.tipo === "sube" ? "más" : "menos") + " que " + antes + "."];
}
function resumen(w, cifra, alto) {   // El período, la cifra, la frase y la gráfica
  const m = datos.realizado[PERIODO]; cabecera(w);
  const x = Math.abs(m.ganancia), f = caja(w, false, 0, 0, 8); f.bottomAlignContent(); const antes = cifra; cifra = Math.round(cifra * (x >= 1e6 ? 0.85 : x >= 1e5 ? 0.9 : 1));   // una cifra larga va un poco más pequeña
  alto += Math.ceil(antes * 1.2) - Math.ceil(cifra * 1.2);   // así nada se mueve al cambiar de período
  creditos(f, m.ganancia, cifra, tono(m.ganancia), true); if (x < (CHICO ? 1e5 : 1e6)) enLingos(junto_a(f, cifra, 13), m.ganancia, 13, true); atencion(f, cifra);
  frase(m).forEach(t => texto(w, t, N(12), GRIS)); w.addSpacer(8);
  if (PERIODO === "hoy" || PERIODO === "d7") semana(w, ANCHO, alto); else barras(w, ANCHO, alto, PERIODO === "todo" ? datos.historia : datos.por_dia.slice(-PERIODOS[PERIODO]));
}
function capital(w) {   // En juego, repartido en una banda
  const c = datos.capital, f = fila(w); dato(f, "En juego", c.total, TINTA); f.addSpacer(); dato(f, "Por vender", datos.por_cobrar.ganancia, TINTA, true);
  const partes = [[c.revisar, "por revisar", AMBAR], [c.mano, "en mano", MANO], [c.publicado, "publicado", PUBLICADO]].filter(p => p[0].costo > 0), suma = partes.reduce((s, p) => s + p[0].costo, 0); if (!partes.length) return;
  w.addSpacer(5); const b = caja(w, false, ANCHO, 5, 2), libre = ANCHO - 2 * (partes.length - 1); let queda = libre; partes.forEach((p, i) => { const an = i === partes.length - 1 ? queda : Math.max(4, Math.round(libre * p[0].costo / suma)); queda -= an; forma(b, an, 5, 2.5, p[2]); });
  w.addSpacer(5); const t = partes.map(p => miles(p[0].costo) + " " + p[1]), tam = t.join("").length > ANCHO / 6.6 ? 10 : 11, l = fila(w, 9); partes.forEach((p, i) => { const g = fila(l, 3); forma(g, 6, 6, 3, p[2]); texto(g, t[i], N(tam), GRIS); });
}

// ---------- Kekos ----------
function cuando(iso) { if (!iso) return ""; const n = diasDesde(iso); return n <= 0 ? hora(iso) : n === 1 ? "ayer" : n < 60 ? "hace " + n + " días" : "hace meses"; }
function estado(en, k, tam) { const f = fila(en, 4); forma(f, 7, 7, 3.5, vivo(k) ? VERDE : MANO); texto(f, k.enLinea ? "Conectado" : k.enLinea === false ? (t => !t ? "Desconectado" : t.startsWith("hace") ? "H" + t.slice(1) : "Salió " + t)(cuando(k.ultimaVez)) : activo(k) ? "Activo " + hora(k.ultimo_contacto) : k.ultimo_contacto ? "Señal " + cuando(k.ultimo_contacto) : "Sin datos", N(tam), vivo(k) ? VERDE : GRIS); }
function cabeza(en, k, tam) { const c = caja(en, false, tam, tam); c.centerAlignContent(); c.backgroundColor = CIRCULO; c.cornerRadius = tam / 2; if (!k.imagen) { c.addSpacer(); texto(c, (k.nombre.match(/[\p{L}\p{N}]/u) || k.nombre)[0].toUpperCase(), S(Math.round(tam * 0.45)), GRIS); c.addSpacer(); return c; }
  // La cabeza ocupa unos 84 px en el centro de una imagen de 108 × 124: se acerca para que llene el círculo.
  const e = tam * 0.96 / 84, i = poner(c, dibujo(tam, tam, d => d.drawImageInRect(k.imagen, new Rect(tam / 2 - 50 * e, tam / 2 - 61 * e, 108 * e, 124 * e))), tam, tam); i.imageOpacity = k.enLinea === false ? 0.55 : 1; return c; }
const cuantos = en => texto(en, kekos.some(k => k.enLinea == null && k.ultimo_contacto) ? pl(conectados, "activo", "activos") : !respuestas ? "Habbo.es no responde" : kekos.every(k => k.enLinea == null) ? "Perfiles ocultos" : kekos.length > LIMITE ? pl(conectados, "conectado", "conectados") : conectados + " de " + pl(kekos.length, "conectado", "conectados"), S(12), conectados ? VERDE : GRIS);

function lista(w) {   // El resumen, el capital y una fila por keko
  const n = Math.max(1, ver.length), alta = CHICO || n > 4 ? 20 : 22, aire = CHICO || n > 4 ? 3 : 5, cifra = CHICO ? 26 : 30, banda = datos.capital.total > 0 ? 44 : 16;
  const libre = ALTO - 27 - Math.ceil(cifra * 1.2) - banda - n * alta - (n - 1) * aire - (15 * frase(datos.realizado[PERIODO]).length) - 87;   // la gráfica se queda con el sitio que sobra
  resumen(w, cifra, Math.max(24, Math.min(datos.por_dia.some(x => x.ganancia) ? 88 : 24, libre))); w.addSpacer(10); capital(w); w.addSpacer(9); forma(w, ANCHO, 1, 0, LINEA); w.addSpacer(8);
  const cab = fila(w, 8); texto(cab, "Kekos", S(13)); if (kekos.length) cuantos(cab); if (kekos.length > ver.length) texto(cab, "y " + (kekos.length - ver.length) + " más", N(12), GRIS); cab.addSpacer(); if (kekos.length) texto(cab, nombreDe(deKekos()), N(12), GRIS); w.addSpacer(5);
  if (!kekos.length) texto(w, "Aún no hay kekos con furnis", N(13), GRIS);
  ver.forEach((k, i) => { if (i) w.addSpacer(aire); const f = fila(w), v = gana(k); cabeza(f, k, alta); f.addSpacer(8); texto(f, recorta(k.nombre, CHICO ? 12 : 15), S(13)); f.addSpacer(8); estado(f, k, 11); f.addSpacer(); creditos(f, v, 13, Math.round(v) < 0 ? ROJO : Math.round(v) ? TINTA : GRIS, true); });
  w.addSpacer();
}

// ---------- Armado ----------
const PANTALLA = Math.min(Device.screenSize().width, Device.screenSize().height);
const [ANCHO, ALTO, ALTO_MEDIO] = (([an, al, me]) => [an - 32, al, me])({ 320: [292, 311, 141], 360: [329, 345, 155], 375: [321, 324, 148], 390: [338, 354, 158], 393: [338, 354, 158], 402: [349, 358, 160], 414: [348, 357, 157], 428: [364, 382, 170], 430: [364, 382, 170] }[PANTALLA] || [0.845, 0.88, 0.39].map(x => Math.round(PANTALLA * x)));
const CHICO = ALTO < 340;
function mensaje(w, titulo, detalle) { w.addSpacer(); logo(w, 44); w.addSpacer(10); texto(w, titulo, S(16)); w.addSpacer(3); const t = texto(w, detalle, N(13), GRIS); t.lineLimit = 3; w.addSpacer(); }
async function hacer(tamaño) {
  const w = new ListWidget(); w.backgroundColor = FONDO; w.setPadding(14, 16, 13, 16); w.refreshAfterDate = new Date(+ahora + CADA * MIN);
  if (tamaño === "small") mensaje(w, "Habbo Inventario", "Usa el tamaño grande"); else if (!listo()) mensaje(w, "Falta conectar tu app", "Abre Scriptable y toca «" + Script.name() + "».");
  else { fallo = await cargar(); if (!datos) mensaje(w, ERRORES[fallo], fallo === "red" || fallo === "servidor" ? "Se vuelve a intentar solo en unos minutos." : "Abre Scriptable y toca «" + Script.name() + "» para revisarlo."); else if (tamaño === "medium") { resumen(w, 30, Math.max(20, ALTO_MEDIO - 27 - 74 - 15 * frase(datos.realizado[PERIODO]).length)); w.addSpacer(); } else lista(w); }
  return w;
}
if (config.runsInWidget) Script.setWidget(await hacer(config.widgetFamily));
else {
  const qr = await desdeQR(); let sigue = true;
  if (qr !== null) sigue = qr;
  else if (!listo()) sigue = await pedirDatos();
  else { const a = new Alert(); a.title = "Habbo Inventario " + VERSION; a.addAction("Ver el widget"); a.addAction("Cambiar los datos"); a.addCancelAction("Cerrar"); const n = await a.presentSheet(); sigue = n === 0 || n === 1 && await pedirDatos(); }
  if (sigue) { const w = await hacer("large"); if (fallo) await aviso(ERRORES[fallo], datos ? "Se muestran los últimos datos guardados." : "Revisa los datos e inténtalo otra vez."); await w.presentLarge(); }
}
Script.complete();

// El icono de la app (96 px)
function ICONO() { return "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"; }
