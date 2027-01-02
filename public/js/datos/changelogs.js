// public/js/datos/changelogs.js — novedades por version, de la mas nueva a la primera.
//
// Texto inerte, ni una linea de logica. Lo consume la ventana «Novedades»
// (componentes/NovedadesModal.js), que se abre sola una vez tras actualizar y, cuando se
// quiera, desde la version de la cabecera: la que corre arriba y las anteriores debajo.
//
// Cada version es una lista de secciones: [subtitulo, parrafo, parrafo...].
//
// Reglas de redaccion (las comprueba npm run verificar):
//   - Idioma sencillo y sobrio, pensando en quien usa la app: que puede hacer ahora y para que
//     le sirve. Nada tecnico (bases de datos, migraciones, formatos, servidores).
//   - Sin exclamaciones ni emojis. Parrafos cortos (300 caracteres como mucho).
//   - Cada version del CHANGELOG.md tiene aqui su entrada, y al reves.

export const CHANGELOGS = {
  '2.4.1': [
    ['Tablas',
      'El Mercadillo, el Inventario y el Historial usan los mismos nombres y el mismo orden. «c/u» es por unidad, en gris; «total» es la fila entera, más marcado.',
      'Cada fila cuadra a simple vista: lo que entra menos el costo total es tu ganancia. Donde a veces decía «margen» ahora dice «ROI».'],
    ['Letra',
      'Toda la app usa una sola letra, Inter, igual en Windows y en Mac. Las cifras siguen alineadas y los títulos de las tablas ya no van en mayúsculas.',
      'El nombre de un furni se lee siempre completo: si no cabe, sigue en otra línea.'],
    ['Mercadillo',
      'La columna nueva «Entraría total» dice cuánto recibirías por todo lo publicado, ya sin la comisión. También está en Inventario, en Publicado.',
      'Al abrir un furni ves tu «Ganancia realizada»: lo que ya ganaste con él en ese keko y con cuántas ventas.'],
    ['Historial',
      'El subtotal de cada día queda bajo su columna. El archivo que exportas para Excel trae las columnas de la tabla, con los mismos nombres; si lo usas en otra hoja, revisa los títulos.'],
    ['Ventana angosta',
      'Lo que no cabe en una tabla pasa al detalle de la fila, así que no hay que deslizar de lado. En «Por asignar», los botones ya no se cortan.',
      'Las fechas del año pasado vuelven a caber en su columna.'],
  ],
  '2.4.0': [
    ['Diseño y temas',
      'La app estrena un aspecto más sobrio, con dos temas que descansan la vista: Grafito (oscuro) y Plomo (claro).',
      'El crédito se escribe «c» y el lingo «L» en todas partes. Donde solo ves una moneda, la otra sale al pasar el ratón.'],
    ['Resumen',
      'Lo primero es lo que ganaste, con su curva. Al recorrerla, la cifra dice cuánto llevabas hasta esa fecha y cuánto entró ese día; un clic abre ese tramo en el Historial.',
      'Lo pendiente sale arriba solo cuando hay algo. En Destacados llega «Mejores furnis»: los que más ganancia te dejaron.'],
    ['Mercadillo',
      'La columna nueva «% ROI» dice cuánto ganas sobre lo que te costó. Al hacer clic en un furni ves solo lo que la fila no dice: lo que te entraría, la comisión, lo invertido y el precio mínimo para no perder.'],
    ['Historial',
      'Los filtros van en una línea que no se va al bajar. Al pasar por un día de la gráfica, todas las cuentas hablan de ese día, y con un clic se queda fijo.',
      'Cada venta ocupa una sola línea, con su % ROI.'],
    ['Inventario',
      'El buscador y las pestañas quedan siempre a la vista, y lo que llegó del Sniper o ya caducó se resume en una línea.',
      'Cada fila dice lo que importa en su pestaña: los días que llevas con el furni, cuánto falta para que caduque la oferta, o cuándo se vendió y quién lo registró.'],
    ['Widget del iPhone',
      'Trae botones para ver Hoy, 7 días, 30 días y Todo sin salir de la pantalla de inicio. Si ya lo usas, Ajustes te avisa y te lleva en dos pasos; tu conexión se conserva.'],
    ['Novedades',
      'Esta ventana también cambia: ahora guarda lo que trajo cada versión. Ábrela cuando quieras desde la versión, arriba a la derecha.'],
  ],
  '2.3.1': [
    ['Widget del iPhone',
      'Tu ganancia, lo que tienes por vender y tus kekos, en la pantalla de inicio de tu iPhone. Es gratis y opcional, y solo mira: desde él nadie puede cambiar nada.',
      'En Ajustes, la app te lleva por cuatro pasos: apuntas la cámara a un código y el teléfono queda conectado. Cada iPhone tiene su propio permiso, y se lo quitas al instante si lo pierdes.'],
  ],
  '2.3.0': [
    ['Resumen',
      'Lo que ganarías al vender lo publicado ahora se llama «Ganancia por vender» (antes, «Ganancia por cobrar»). Las cuentas son las mismas.'],
  ],
  '2.2.0': [
    ['Pantalla completa',
      'La app aprovecha todo el ancho: las columnas del Mercadillo, el Inventario y el Historial se reparten el espacio, y en la Auditoría y Ajustes las tarjetas van de a dos cuando caben.'],
    ['Auditoría',
      'También revisa lo que tienes a la venta en Habbo, no solo lo que tienes en la mano. Cada furni sale una sola vez, con sus dos cuentas, y cada diferencia trae su botón para resolverla. Para eso, tu Sniper tiene que enviar lo que está a la venta.',
      'Lo que se acaba de mover sale aparte, como «se está aclarando»: no cuenta como diferencia y no tienes que hacer nada.'],
    ['Kekos',
      'Si un keko sale con su inicial en vez de su cara, pasa el ratón por encima: te dice por qué. Suele ser porque la cuenta cambió de nombre en Habbo.'],
  ],
  '2.1.1': [
    ['Publicaciones del Sniper',
      'Cuando una oferta caduca y tu Sniper vuelve a publicar ese furni enseguida, la app usa ese mismo lote, con el precio y la hora nuevos. Antes se quedaba con la oferta vieja.',
      'El Sniper ya no toma furnis de otro keko al publicar, y una publicación vieja que llega días después ya no cambia nada que tengas en la mano.'],
  ],
  '2.1.0': [
    ['Kekos manuales',
      'En los kekos sin Sniper puedes cambiar el precio de lo publicado: haz clic en el precio, con el lápiz, y elige cuántas unidades. Antes de guardar ves cómo cambian la comisión y tu ganancia.',
      'Ya no muestran la caducidad de sus ofertas ni te avisan de ella. En Habbo siguen caducando a los 7 días.'],
    ['Mercadillo',
      'Las columnas van en el orden de una cuenta: cuántas tienes, lo que te costaron, a cuánto las vendes y lo que ganas.'],
  ],
  '2.0.0': [
    ['Resumen',
      'Un centro de mando nuevo: arriba eliges el keko, el período y la moneda, y la app lo recuerda. Ves el capital que tienes en juego, la ganancia que ya hiciste y la que te falta por lo publicado.',
      'Lo que pide algo de ti (pérdidas, ventas por asignar, compras por revisar, ofertas que caducan) sale junto, y cada aviso te lleva a su lugar.'],
    ['Kekos y destacados',
      'Una tabla compara el capital y la ganancia de cada cuenta. En Destacados están lo que más te dejaría, lo que más vendes y el capital dormido: lo que lleva 14 días o más sin moverse.'],
  ],
  '1.10.1': [
    ['Furnis fantasma',
      'Si un furni que volvió del Mercadillo se registró dos veces, la app te avisa y marca el lote repetido como «Fantasma». Con «Ver cómo limpiarlos» tienes la lista y tres pasos guiados.',
      'La pestaña «Expirado» del Mercadillo de Habbo es solo un aviso: no hace falta tocarla.'],
  ],
  '1.10.0': [
    ['Lo que vuelve del Mercadillo',
      'Una oferta dura 7 días y, si nadie la compra, el furni vuelve a tu inventario de Habbo. La app lo nota sola con el inventario que envía tu Sniper, lo regresa a Comprado y te avisa.'],
    ['Caducidad',
      'En Publicado y en el Mercadillo ves cuánto le queda a cada oferta del Sniper, en ámbar si es menos de un día. Lo que ya caducó también se puede retirar desde la app.'],
    ['Auditoría',
      'Si te sobra algo que tenías publicado, te lo dice y lo regresas a Comprado con un clic.'],
  ],
  '1.9.0': [
    ['Historial',
      'Todas tus ventas en un solo lugar, de la más reciente a la más antigua y sin importar el keko. Cada día lleva su total, y puedes filtrar por furni, fechas, keko, quién la registró o solo las que perdieron.',
      'Una gráfica muestra la ganancia de cada día. Desde cada venta saltas a su lote en el Inventario o la deshaces, y con «Exportar CSV» guardas lo que ves en un archivo para Excel.'],
    ['Ventas a mano',
      'Las que anotas el mismo día ahora guardan la hora, así quedan en su lugar exacto.'],
  ],
  '1.8.0': [
    ['Inventario',
      'Los lotes del mismo furni van juntos en una fila, con el total de unidades, lo que costaron y el rango de precios. Un clic los despliega del más antiguo al más nuevo, con la marca «1º en salir».',
      'Puedes publicar o vender desde la fila del furni o desde un solo lote. Si publicas una parte, el lote se divide solo.'],
    ['Kekos',
      'Cada keko estrena encabezado, con una dona y una barra de colores que muestran dónde está tu dinero, furni por furni.'],
  ],
  '1.7.0': [
    ['Ventas del Sniper',
      'Tu Sniper anota tus ventas solo: cuando alguien compra uno de tus furnis en el Mercadillo, la venta aparece en el keko correcto, con la hora, lo que te entró y la ganancia.',
      'Si no sabe a qué lote pertenece una venta, queda en «Por asignar», en el Inventario, para que la asignes o la descartes.'],
    ['Avisos',
      'Te avisamos de cada venta dentro de la app, o con una notificación si está minimizada. Puedes apagarlo en Ajustes › Notificaciones.'],
  ],
  '1.6.1': [
    ['Errores',
      'Si algo falla al abrir, la app ya no se queda cargando: muestra qué pasó, con un botón para copiar los detalles y otro para reintentar. Un botón rojo, arriba a la derecha, guarda los errores de la sesión.',
      'Si falla una sección, un keko o un lote, solo esa parte lo avisa y el resto sigue funcionando.'],
  ],
  '1.6.0': [
    ['Una tarjeta por keko',
      'El Inventario y el Mercadillo se ordenan por keko, cada uno con su cara de Habbo, sus lotes y lo que costaron. El encabezado se queda a la vista al bajar, y con «Ir a» saltas directo al que buscas.'],
    ['Acciones por keko',
      '«Publicar», «Vendido» y «Retirar» solo mueven las unidades del keko donde los pulsas, y una parte de un lote ya no pierde su keko.'],
  ],
  '1.5.2': [
    ['Auditoría',
      'Solo propone que un furni volvió de otro keko cuando el inventario de ese keko lo confirma. En los demás casos, eliges tú de dónde vino.'],
  ],
  '1.5.1': [
    ['Auditoría',
      '«Quitar de la auditoría» ya no ocupa una fila propia: va junto al botón para registrar la entrada o junto al nombre del furni.'],
    ['Tasa del lingo',
      'Queda fija en 50 créditos, como en Habbo.es.'],
  ],
  '1.5.0': [
    ['Tokens del Sniper',
      'Al eliminar un token revocado decides si conservas lo que envió ese Sniper o haces una limpieza profunda de su keko. Antes de borrar ves cuánto se va y tienes que confirmarlo; si el keko tiene un token activo, la limpieza se bloquea.'],
  ],
  '1.4.0': [
    ['Auditoría',
      'Si compraste el mismo furni a precios distintos, sale una línea por cada precio, con su botón para registrarla. Cuando tu Sniper envía el inventario, las diferencias se actualizan solas.'],
    ['Avisos',
      'Si la app está minimizada y aparece una diferencia nueva, te lo dice una notificación en Windows o un número en el Dock del Mac. En Ajustes › Notificaciones eliges cuáles quieres.'],
    ['Catálogo y tokens',
      'Los furnis de Habbo.es se ponen al día solos cada vez que abres la app, y los tokens revocados se pueden eliminar para siempre.'],
  ],
  '1.3.0': [
    ['Costos del Sniper',
      'Tu Sniper dice cuánto te costó cada furni: al registrar una entrada en la Auditoría, el precio ya viene puesto y solo confirmas. Si es un promedio de varias compras, lo verás marcado.',
      'Si conoce el precio de solo algunas unidades, la app propone esas y las demás las anotas aparte.'],
    ['Novedades',
      'Cada vez que la app se actualiza, una ventana cuenta lo que cambió.'],
  ],
  '1.2.0': [
    ['Kekos manuales',
      'Registra en Ajustes tus cuentas sin Sniper, como una bodega o un keko de tradeos. Sus furnis nunca aparecen en la Auditoría de tus Snipers.'],
    ['Compras y ventas',
      'Al anotar una compra o una venta eliges el keko, así una venta desde tu bodega nunca descuenta furnis de un keko con Sniper. Lo que tenías sin keko se ordena desde Ajustes.'],
    ['Conexión con el Sniper',
      'Ajustes muestra los datos que te pide cada Sniper, con su botón de copiar, y en qué keko trabaja cada uno.'],
  ],
  '1.1.0': [
    ['Auditoría',
      'La app compara el inventario de Habbo que envía cada Sniper con lo que tienes en la mano y muestra solo las diferencias, con las opciones para resolverlas.'],
    ['Kekos',
      'Cada lote sabe en qué cuenta de Habbo está.'],
  ],
  '1.0.0': [
    ['Primera versión',
      'Tus furnis por lotes, en tres estados (en la mano, publicado y vendido), con la comisión exacta del Mercadillo de Habbo.es y la ganancia neta de cada venta.',
      'Resumen, Mercadillo, ventas a mano, furnis LTD con su número, importación desde Excel y conexión con el Sniper para recibir las compras al momento.'],
    ['Instalación',
      'Para Windows y Mac, con un asistente que te guía la primera vez y actualizaciones automáticas.'],
  ],
};
