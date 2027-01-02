# Registro de cambios

Todos los cambios importantes de Habbo Inventario se anotan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones siguen
[Versionado Semántico](https://semver.org/lang/es/).

Cada versión indica en **Migraciones de Supabase** si hace falta ejecutar un archivo
nuevo de `supabase/migrations/`. Las apps instaladas se actualizan solas, así que esa
migración debe ejecutarse **antes** de publicar el Release en GitHub.

## [2.4.1] - 2027-01-02

### Añadido

- **«Entraría total» en el Mercadillo y en Inventario → Publicado:** lo que recibirías por todo lo que
  tienes publicado de ese furni, ya sin la comisión.
- **«Ganancia realizada» en el detalle del Mercadillo:** lo que ya ganaste con ese furni en ese keko y
  con cuántas ventas.

### Cambiado

- **Los mismos nombres y el mismo orden en todas las tablas** (Mercadillo, Inventario e Historial),
  también en las ventanas y en la Auditoría. «c/u» es por unidad, en gris; «total», la fila entera, más
  marcado. Cada fila cuadra: lo que entra menos el costo total es la ganancia.

  | Nombre | Qué es |
  |---|---|
  | Costo c/u · Costo total | Lo que pagaste |
  | Lista c/u · Venta c/u | Lo que paga el comprador |
  | Entraría total · Entró total | Lo que recibes, ya sin la comisión |
  | Ganancia esp. · Ganancia | Lo que entra menos el costo total |
  | % ROI | Esa ganancia sobre el costo (antes, a veces, «margen») |

- **Una sola letra en toda la app: Inter.** Viene dentro de la app, así que se ve igual en Windows y en
  Mac y no necesita internet. Las cifras siguen alineadas. Solo el SQL, las claves, los tokens, los
  nombres de archivo y el informe de errores usan una letra de ancho fijo.
- **Los títulos de las tablas** van como en una frase («Costo total»), no en mayúsculas.
- **Historial:** el subtotal de cada día queda bajo su columna.
- **«Exportar CSV»** lleva las columnas de la tabla, con su nombre y su orden. Después van la comisión,
  los lingos por unidad, quién la registró y el lote. Si tienes una hoja que lee ese archivo, revísala:
  los títulos cambiaron.
- **En ventanas angostas** salen algunas columnas y el detalle de la fila dice lo que falta. El nombre
  de un furni que no cabe sigue en otra línea, ya no se corta con «…».

### Corregido

- **Las fechas de 2026 se salían de su columna** al empezar 2027. El año aparece solo si la fecha es de
  hace más de 11 meses.
- **«Por asignar» en la ventana angosta:** los botones ya no se cortan. El motivo y los botones bajan a
  una segunda línea.
- **Mercadillo en la ventana angosta:** ya no se desliza de lado, y un rango de precios no se sale de
  su columna.
- Un número de lote de cuatro cifras ya no toca el texto de al lado al desplegar un furni.

### Migraciones de Supabase

**Ninguna.** No hay que ejecutar nada.

## [2.4.0] - 2026-12-30

### Añadido

- **Novedades de todas las versiones.** Arriba a la derecha, en todas las secciones, está la versión
  que usas (`v2.4.0`): un clic abre **Novedades**, con lo que trajo esa versión y todas las anteriores.
  Es la misma ventana que sale una sola vez al actualizar, ahora sobria y ordenada por secciones.
- **Widget del iPhone 1.2.0**, con botones para ver **Hoy, 7 días, 30 días y Todo** sin abrir Scriptable:
  cambian la ganancia, la gráfica y lo que ganó cada keko, y el iPhone recuerda el último que elegiste.
  Siempre va en oscuro, también con el iPhone en modo claro.
  - A quien ya lo usa, la app le avisa en **Ajustes → Widget del iPhone** y lo lleva en dos pasos: el
    script nuevo y tu Supabase. La conexión se conserva: no hay que escanear nada.
    [Cómo actualizarlo](https://github.com/xJp-P/Habbo-inventario/blob/main/docs/WIDGET-IPHONE.md#actualizar-el-widget).
- **Mercadillo: la columna «% ROI»**, lo que ganarías (ya sin la comisión) sobre lo que te costó.
- **Resumen: «Mejores furnis» en Destacados**, los que más ganancia dejaron en el período.

### Cambiado

- **Dos temas nuevos en toda la app: Grafito (oscuro) y Plomo (claro)**, con el contraste comprobado.
  El menú y la cabecera son planos.
- **El crédito se escribe «c»** en toda la app, también en los avisos y en el archivo del Historial.
  El lingo sigue siendo «L».
- **Resumen.** Sin tarjetas: manda la ganancia realizada, con su curva. Al recorrerla, la cifra dice
  cuánto llevabas hasta esa fecha y cuánto entró ese día, semana o mes; un clic abre ese tramo en el
  Historial. Se ve una sola moneda (la otra, al pasar el ratón) y lo pendiente sale solo si hay algo.
- **Mercadillo.** El detalle de cada furni muestra solo lo que la fila no dice: lo que te entraría, la
  comisión, lo invertido, el precio mínimo para no perder y lo que ya ganaste con él en ese keko.
- **Historial.** Los filtros van en una línea que no se va al bajar. El resumen es una sola franja: al
  pasar por un día de la gráfica, todas las cuentas hablan de ese día, y un clic lo deja fijo. Cada
  venta ocupa una línea, con su % ROI.
- **Inventario.** Buscar y las pestañas quedan a la vista al bajar, y los avisos van en una línea. Cada
  fila dice los días en mano, lo que falta para que caduque la oferta, o cuándo se vendió y quién lo
  registró. En la ventana angosta ya no hay que deslizar de lado.

### Migraciones de Supabase

**Ninguna obligatoria.** Si no usas el widget, no hay que ejecutar nada.

- `20261023000000_periodos_widget.sql` (opcional, requiere la `20261022000000`): los datos de los
  botones del widget. El asistente copia de una vez las que te falten. No cambia tus lotes ni tus ventas.

## [2.3.1] - 2026-12-25

### Añadido

- **Widget para el iPhone.** Tu ganancia de 30 días, lo de hoy, el capital en juego, lo que queda por
  vender y tus kekos, en la pantalla de inicio. Es opcional y gratis, usa la app
  [Scriptable](https://apps.apple.com/es/app/scriptable/id1405459188) (iOS 17 o posterior) y **solo
  lee**: desde el widget no se puede cambiar nada. Cómo ponerlo, paso a paso y con imágenes:
  [guía del widget](https://github.com/xJp-P/Habbo-inventario/blob/main/docs/WIDGET-IPHONE.md).
  - **Ajustes → Widget del iPhone** trae un asistente de cuatro pasos: preparar tu Supabase, poner el
    script en Scriptable, conectar el iPhone y agregar el widget. La app nota sola cuándo está listo
    cada paso que depende de tu Supabase o del iPhone.
  - **Se conecta con un código QR:** la cámara del iPhone lo lee, Scriptable pregunta si quieres
    conectarlo y listo. El código lleva un token, así que no se guarda en ningún archivo ni registro,
    y desaparece al conectar. Si la cámara no funciona, los datos se pueden pasar a mano.
  - **Un token por iPhone**, que solo sirve para leer el resumen. La lista dice cuándo leyó cada uno,
    y «Revocar» lo corta al instante.
  - El script es público y no trae datos de nadie:
    [`scripts/widget/HabboInventario.js`](https://github.com/xJp-P/Habbo-inventario/blob/main/scripts/widget/HabboInventario.js).
    En Scriptable debe llamarse exactamente `HabboInventario`; con otro nombre, el código QR no lo
    encuentra.

### Migraciones de Supabase

**Ninguna obligatoria.** Si no usas el widget, no hay que ejecutar nada.

- `20261022000000_resumen_widget.sql` (opcional, requiere la `20261021000000`): solo para el widget.
  El asistente la copia y te lleva al SQL Editor. No cambia tus lotes ni tus ventas.

## [2.3.0] - 2026-12-24

### Cambiado

- En el Resumen, «por cobrar» ahora dice **«por vender»**: «Ganancia por vender», la columna «Por
  vender» de la tabla por keko y «Más por vender» en los destacados. Las cuentas son las mismas.

### Migraciones de Supabase

Ninguna: no hay que ejecutar nada.

## [2.2.0] - 2026-12-21

### Añadido

- **La Auditoría también compara lo que tienes a la venta en Habbo.** Hasta ahora solo miraba lo
  que hay en la mano: si una publicación del Sniper se perdía, la app seguía mostrando el furni
  en la mano para siempre. Ahora el Sniper puede enviar la lista de lo que cada keko tiene a la
  venta en el Mercadillo, y la Auditoría la compara con lo publicado en la app:
  - cada furni sale **una sola vez**, con sus dos cuentas (en la mano y a la venta), y arriba se
    ve cuándo llegó cada foto y cuánto cuadra;
  - **a la venta y en la app en la mano:** «Publicarla en la app» la pasa a Publicado con el
    precio y la hora de Habbo;
  - **a la venta con otro precio, otra hora o sin su número LTD:** «Poner el precio de Habbo»
    corrige ese lote;
  - **publicada en la app y ya no a la venta:** «Volvió del Mercadillo», «Se vendió…», está en
    otro keko o se borra. Si en la mano sobra justo esa cantidad, lo dice («Comprobado»);
  - **a la venta y la app no la tiene:** «Agregar ya publicada…», con su costo, o «Quitar de la
    auditoría» si no es mercancía;
  - lo que se acaba de mover sale como **«se está aclarando»**: dice qué falta, no cuenta como
    diferencia y, si en 10 minutos sigue igual, pasa a la lista.
- **Nada de esto se corrige solo.** Todo lo decides con un clic, y la base vuelve a comparar antes
  de tocar un lote: si lo que veías ya cambió, no hace nada y te lo dice. La app anota qué habría
  corregido por su cuenta (`scripts/observar-mercadillo.sql`, solo lectura) para decidir más
  adelante si conviene encenderlo.
- **La app llena la pantalla completa.** El contenido llegaba como mucho a 1.180 px; ahora ocupa
  todo el ancho hasta unos 2.000 px, y con el menú escondido usa también ese espacio. Las tablas
  del Mercadillo, el Inventario y el Historial reparten lo que sobra entre sus columnas; la
  Auditoría pone sus tarjetas de a dos y Ajustes deja «Conexión» y «Kekos» lado a lado cuando
  caben. En ventanas pequeñas, todo igual que antes.
- **La inicial de un keko dice por qué no sale su cara.** Si Habbo.es no encuentra la cuenta
  (cambió de nombre o se cerró), al pasar el ratón explica cómo recuperarla: renombrar el keko en
  Ajustes.

### Cambiado

- Eliminar tokens con **limpieza profunda** borra también la foto del Mercadillo de ese keko y sus
  diferencias.

### Para el Sniper

- Función nueva `auditar_mercadillo`: la foto de lo que hay a la venta. El contrato está en la
  sección 7 de [`docs/INTEGRACION-SNIPER.md`](docs/INTEGRACION-SNIPER.md). Mientras un Sniper no
  la envíe, la Auditoría de su keko funciona como en la 2.1.1.

### Migraciones de Supabase

Son dos, en este orden. Hay que correrlas **antes de publicar** el Release. Ninguna cambia tus
lotes al instalarse.

- `20261020000000_foto_mercadillo.sql` (requiere la `20261019000000`): recibe y compara la foto del
  Mercadillo.
- `20261021000000_auditoria_con_mercadillo.sql` (requiere la `20261020000000`): la lleva a la
  Auditoría y le da sus botones. Sin ella, la Auditoría funciona como en la 2.1.1.

## [2.1.1] - 2026-12-04

### Corregido

- **El Sniper ya puede volver a publicar algo cuya oferta acaba de caducar.** Una oferta del
  Mercadillo dura 168 horas; al vencer, el furni vuelve a la mano, pero la app solo lo pasaba a
  Comprado cuando llegaba la foto del inventario del Sniper. Si el Sniper lo volvía a publicar
  antes de esa foto (el 26-11 pasó 23 segundos después de caducar) o sin haberlo visto volver,
  la app rechazaba la publicación («No hay stock disponible…») y el lote se quedaba en
  Publicado con la fecha y el precio de la oferta vieja. Ahora esa publicación reutiliza el
  lote caducado de ese keko: toma la hora, el precio y la moneda de la oferta nueva y conserva
  el keko, el costo, las notas y el número LTD (si es una parte, el lote se divide). Va primero
  lo que está en la mano en ese keko, después lo caducado de ese keko y después lo que no
  tiene keko; lo del Sniper antes que lo publicado a mano y lo más antiguo antes.
- **El Sniper ya no toma unidades de otro keko al publicar.** Si un keko no tenía nada en la
  mano, la app podía tomar una unidad de otro keko y moverla. Ahora se rechaza, y el motivo dice
  cuántas unidades tiene la app en la mano en otros kekos (para resolverlo en la Auditoría si
  se movieron).
- **Una publicación atrasada ya no pone en Publicado algo que está en la mano.** El Sniper guarda
  lo que la app le rechaza y lo vuelve a intentar en otra sesión: el 04-12 entró una publicación
  del 26-11 y pasó a Publicado un furni que estaba en la mano (la foto siguiente lo corrigió).
  Ahora, si la oferta de esa publicación ya caducó y después llegó una foto de ese keko, la app
  la da por recibida sin tocar nada. Si no llegó ninguna foto después (el Sniper estuvo días
  sin conexión), se registra como siempre, para que sus ventas casen con su lote.

### Migraciones de Supabase

- `20261019000000_publicar_lo_caducado.sql` (requiere la `20261018000000`). Hay que correrla
  **antes de publicar** el Release. Sin ella todo sigue como en la 2.1.0. No cambia ninguna
  tabla: rehace la función que recibe las publicaciones del Sniper y agrega una de consulta.

## [2.1.0] - 2026-10-19

### Añadido

- **Cambiar el precio de lo publicado en un keko manual.** En un keko que no es de ningún
  Sniper (como una bodega o tu cuenta principal), el precio de lista lleva un lápiz en vez del
  candado: un clic en el precio, en el Mercadillo o en Inventario › Publicado (en la fila del
  furni y en cada lote), o «Cambiar precio» en el detalle de la fila, abre la ventana
  **«Cambiar el precio de lista»**:
  - si la fila tiene varios precios, eliges cuál y cuántas unidades (por defecto, todas);
  - el precio nuevo va en créditos (el Mercadillo de Habbo vende en créditos), o con
    «Ingresar precio neto» escribes lo que quieres que te entre y la app calcula el de lista;
  - debajo del precio, su equivalente en L y lo que te entra tras la comisión; después, el
    antes → ahora del precio, la comisión, lo que te entraría y la ganancia esperada, en cr y
    en L, al instante;
  - si es una parte de un lote, el lote se divide: se queda con el resto a su precio y la
    parte va a un lote nuevo. Van primero las publicadas hace más tiempo y la fecha de
    publicación no cambia (el orden en que se venden sigue igual);
  - un aviso en rojo si el precio nuevo no cubre lo que costó, con el mínimo para no perder;
  - un precio en lingos que venía del Excel pasa a créditos.
- En un keko con Sniper el precio **no** se cambia (tampoco lo que publicaste tú ahí): lo
  controla el Sniper desde Habbo. El candado lo explica al pasar el ratón.

### Cambiado

- **El Mercadillo, en orden contable**: Publicadas · Costo prom. · Precio de lista · Ganancia
  esp. · Caducidad · Publicado por.
- **Los kekos manuales no tienen caducidad.** La app no sigue sus ofertas: en su tarjeta del
  Mercadillo no hay columna «Caducidad» (su espacio lo toma «Publicado por», así los cuatro
  números quedan alineados con los de los kekos con Sniper), en Inventario › Publicado no hay
  «Caducada» ni «caduca en» (solo cuándo se publicó) y el Resumen no avisa de sus ofertas
  vencidas. En los kekos con Sniper y en «Sin keko», las 168 horas siguen igual. Ojo: en Habbo
  sus ofertas caducan igual a los 7 días; cuando una vuelva, retírala tú.
- «Retirar» aparece en el Mercadillo siempre que se pueda retirar (antes, un lote muy viejo
  sin «publicado por» de un keko manual se quedaba sin el botón).

### Migraciones de Supabase

- `20261018000000_precio_kekos_manuales.sql` (requiere la `20261017000000`). Hay que correrla
  **antes de publicar** el Release. Sin ella, todo lo demás funciona (el orden nuevo y los
  kekos manuales sin caducidad), pero cambiar un precio avisa que falta esta migración. No
  cambia ninguna tabla ni función anterior: solo agrega dos funciones.

## [2.0.0] - 2026-10-09

Un hito: el Resumen se rehízo de cero. No rompe nada ni cambia la base de datos. Desde esta
versión los números avanzan de a un dígito (después de la 2.0.9 viene la 2.1.0, y después
de la 2.9.9, la 3.0.0).

### Añadido

- **El Resumen nuevo, un centro de mando.** Una **barra de control** fija arriba (también al
  bajar) con tres decisiones que valen para toda la vista y se recuerdan en el equipo:
  - el **keko** (Todos, cada keko con su cara o «Sin keko»);
  - el **período** de lo vendido (7 d, 30 d, Este mes o Todo; abre en 30 d);
  - la **moneda** que va grande (cr o L).
- **Todo el dinero en las dos monedas**: la elegida grande y la otra debajo. Al pasar el
  ratón, la conversión exacta («11.389 cr = 227,78 L (1 L = 50 cr)»).
- **Tres cifras principales**:
  - el **capital en juego** (lo que invertiste y aún no vendes), repartido en por revisar,
    en mano y publicado;
  - la **ganancia realizada** del período, con la variación contra el período anterior
    (7 y 30 días contra los 7 y 30 de antes; «Este mes», contra los mismos días del mes
    anterior);
  - la **ganancia por cobrar** de lo publicado, con lo que te entraría y la comisión.
- **El ciclo de tus furnis**: Por revisar → En mano → Publicado → Vendido, con unidades y
  dinero. Cada etapa abre su sección.
- **Rendimiento**: ventas, lo que te entró, la comisión pagada y el margen, con un gráfico
  de ganancia por día (Sniper en verde, tú en azul, los días con pérdida en rojo; por
  semana o por mes en los períodos largos). Un clic en una barra abre ese día en el
  Historial.
- **Necesita tu atención**: una sola bandeja con lo que pide algo de ti, de lo más grave a
  lo menos: lo publicado con pérdida, las ventas del Sniper por asignar, las compras por
  revisar, los furnis fantasma, las diferencias de la Auditoría, las ofertas del Sniper
  caducadas y las que caducan hoy. Cada aviso lleva a su lugar exacto (la Auditoría, en el
  keko del aviso). Mide lo mismo que «Rendimiento» y, si no caben, tiene scroll por dentro.
- **Por keko**: el capital, lo por cobrar y la ganancia realizada de cada keko, con la hora
  del último inventario de cada Sniper. Un clic en una fila filtra todo el Resumen.
- **Destacados**: «Más por cobrar» (abre el furni en el Mercadillo), «Más vendidos» (abre
  el Historial de ese furni) y **«Capital dormido»**: los lotes con 14 días o más en mano
  (desde 30, en ámbar), que abren Comprado con el lote iluminado. Mide lo mismo que «Por
  keko» y, si no caben, tiene scroll por dentro.
- En una ventana angosta, el Resumen pasa a dos columnas y los avisos van primero.
- El Historial se abre desde el Resumen con su período y su keko, y los conserva.

### Cambiado

- **El Lingo es «L» en toda la app, sin íconos**: la cabecera («1 L = 50 cr»), el selector
  de moneda de «+ Compra», «Venta» y «Publicar» (Créditos | Lingos), el Inventario, el
  Historial, la Auditoría y las ventanas de venta y retiro. Nunca «lg» ni el diamante. El
  crédito es «cr», también sin ícono. Las frases siguen diciendo «lingos» («tradeo en
  lingos»).
- **La tarjeta de la tasa del Lingo desaparece**: la de Habbo.es está en la cabecera. Si tu
  base guardaba otra, el Resumen lo avisa y ofrece «Usar 50 cr».
- Cada tarjeta del Resumen tiene su propia barrera: si una falla, las demás se ven normal.

### Migraciones de Supabase

- Ninguna: esta versión no cambia la base de datos.

## [1.10.1] - 2026-10-09

### Añadido

- **Aviso de furnis fantasma** (de antes de la 1.10.0). Si una oferta caducó antes de la
  1.10.0 y el furni que volvió a la mano se registró con «Entrada con costo», la oferta
  vieja se quedó en Publicado: el mismo furni contaba dos veces en el Mercadillo y en la
  ganancia esperada. Ahora la app lo detecta y avisa en ámbar arriba del Mercadillo y de
  Inventario › Publicado, con los kekos donde están. En las listas lleva una etiqueta gris
  punteada: «N fantasma» en «Publicado por» y en la fila del furni, «Fantasma» en el lote.
- Solo se marca lo que tiene la **huella** de la duplicación: una entrada de la Auditoría
  del mismo keko y furni, del día en que caducó o después, por todas las unidades (en un
  LTD, otra copia con el mismo número). Una oferta real caducada nunca sale.
- **Ventana «Ver cómo limpiarlos»**: la lista por keko con la hora de su inventario (en
  ámbar si es de hace más de una hora) y tres pasos: revisar, limpiar y comprobar. «Copiar
  SQL» copia cada script, «SQL Editor» abre el editor de tu proyecto y «Comprobar de nuevo»
  vuelve a mirar y cierra el aviso cuando ya no queda ninguno. Al pie, «Copiar «Deshacer»».
  La app no borra nada: la limpieza se hace en tu Supabase, revisando primero. Sin la
  migración 21, la ventana pide instalarla antes.
- **«Ahora no»** oculta el aviso en ese equipo hasta que la lista de fantasmas cambie.
- Los scripts de `scripts/limpiar-fantasmas/` van en el instalador (la ventana los copia).

### Cambiado

- `1-revisar.sql` y `2-limpiar.sql` exigen la huella. Antes, una oferta real que caducó y
  todavía no se veía de vuelta en la mano también cumplía la regla.
- **La pestaña «Expirado» del Mercadillo de Habbo es solo un aviso**. El Sniper la midió:
  lista lo que caducó y marcarla como vista no mueve nada a la mano. El aviso de caducadas
  de Publicado, los scripts y el README ya no piden recoger nada.

### Migraciones de Supabase

- Ninguna: esta versión no cambia la base de datos.

## [1.10.0] - 2026-10-08

### Añadido

- **Lo que vuelve del Mercadillo vuelve solo a Comprado**. Una oferta del Mercadillo de
  Habbo.es dura 168 horas (7 días); si caduca, el furni vuelve al inventario del keko, pero
  el Sniper no lo avisa (solo lo hace cuando retiras una oferta en el juego). Ahora, con
  cada inventario que envía el Sniper, la base devuelve a Comprado lo que estaba publicado
  **en ese keko** hace 168 h o más y que el inventario trae en la mano: hasta las unidades
  que sobran, primero lo que publicó el Sniper y después lo tuyo, del más antiguo al más
  nuevo, y un LTD solo si el inventario trae su número. Vuelve a su lote de origen si
  sigue en mano al mismo costo; si no, como lote aparte en ese keko. Nunca toca otro keko
  y queda anotado en la bitácora del Sniper.
- **Aviso de lo que volvió**: dentro de la app, uno ámbar («Volvió del Mercadillo en
  Keko: …») con «Ver», que abre Comprado de ese keko con esos lotes desplegados e
  iluminados. Con la app minimizada, una notificación de Windows (o el Dock en Mac), con el
  interruptor «Tu inventario de Habbo» de **Ajustes → Notificaciones**.
- **«Caducada» en Inventario › Publicado**: etiqueta ámbar en Estado y, bajo cada lote,
  «Caducó hace 2 d 3 h» o «Caduca en 22 h 59 min», al minuto. La fila del furni dice
  «N caducadas» y arriba sale un aviso si hay caducadas a la vista. En lo que publicaste
  tú, el tiempo cuenta desde que pulsaste «Publicar» (es aproximado).
- **Columna «Caducidad» en el Mercadillo**: cuánto le falta a la oferta del Sniper que
  caduca antes, con su día y hora (en ámbar si falta menos de un día), o «Caducada · hace
  6 h». Solo con lo que publicó el Sniper: lo que publicaste tú muestra «—». «Publicado
  por» suma «N caducadas».
- **Auditoría: «Puede ser lo que tenías publicado»**. Si un sobrante coincide con algo
  publicado en ese keko o sin keko, un recuadro morado muestra esos lotes (caducados o
  vigentes) y el botón «Volvió del Mercadillo», que confirma cuántas unidades y de qué
  lotes vuelven a Comprado. Solo devuelve hasta lo que sobra en el último inventario del
  Sniper. Sirve para lo que retiraste sin que el Sniper lo viera.
- **Línea verde en la Auditoría** con lo que volvió solo en las últimas 24 horas, y «Ver
  en Comprado».
- Modo demo: botón «Regreso del Mercadillo» en Ajustes.

### Cambiado

- **«Retirar» acepta lo que publicó el Sniper si su oferta ya caducó** (en el Mercadillo,
  en Publicado y en el lote). Primero retira lo tuyo y después lo del Sniper caducado, del
  más antiguo al más nuevo; lo del Sniper aún vigente se sigue retirando desde el juego.
  El diálogo dice cuántas unidades son tuyas y cuántas del Sniper.
- La respuesta de `auditar_inventario` trae además `regresos`: lo que volvió con ese
  inventario (ver `docs/INTEGRACION-SNIPER.md`). El Sniper no necesita cambios.

### Corregido

- **Los furnis caducados ya no quedan como fantasmas**: lo que volvía del Mercadillo
  seguía en Publicado para siempre y la Auditoría lo mostraba como sobrante (y, si se
  registraba con «Entrada con costo», quedaba repetido). Lo que ya registraste así no
  vuelve solo, porque ya no sobra: retira la caducada y da de baja la entrada repetida
  desde la Auditoría.

### Migraciones de Supabase

- `20261017000000_regreso_mercadillo.sql` (requiere la `20261016000000`). Hay que correrla
  **antes de publicar** el Release. Sin ella, la app muestra las caducadas y la columna
  «Caducidad», pero nada vuelve solo, la Auditoría no ofrece «Volvió del Mercadillo» y
  «Retirar» de lo del Sniper caducado avisa que falta esta migración.

## [1.9.0] - 2026-10-03

### Añadido

- **Historial de ventas**: una sección nueva del menú, debajo de Inventario, con todas las
  ventas de la cuenta en orden cronológico, sin importar el keko: un libro mayor para
  auditar. No reemplaza Inventario › Vendido, que sigue por keko.
- **Cuatro tarjetas** que siguen los filtros: Ventas (unidades, furnis distintos y reparto
  entre el Sniper y lo manual), Entró (lo neto, con la comisión pagada y el costo),
  Ganancia (margen y reparto) y Mejor furni (el que más ganó sumando todas sus ventas).
  Con «Todo», los totales son los mismos de «Ventas realizadas» del Resumen.
- **Filtros** en una barra que se queda fija al bajar: buscar un furni (sin importar las
  tildes; también «#número» de un LTD), rango de fechas (Hoy, 7 días, 30 días, Este mes,
  Todo o fechas propias), uno o varios kekos (menú con casillas, la cara y las ventas de
  cada uno), origen (Todas, Sniper o Manual) y «Con pérdida». Los filtros activos se ven
  como chips con ✕ y «Limpiar». La app recuerda en ese equipo el rango, los kekos, el
  origen, «Con pérdida» y el orden; la búsqueda no.
- **El libro**, agrupado por día: cada día con su subtotal (ventas, lo que entró y la
  ganancia) en un encabezado que se queda fijo bajo los filtros. Columnas: hora, furni
  (con su LTD y cómo se vendió), keko, cantidad, precio c/u (lo que pagó el comprador, en
  lingos si fue un tradeo en lingos), lo que entró, ganancia con margen y origen. Se
  ordena por hora, por lo que entró o por ganancia con un clic en el título; «Ver 60 más».
  Lo que se registró a mano antes de esta versión va «sin hora», al final de su día; lo
  importado del Excel, en «Sin fecha». Con la ventana angosta se ocultan las columnas Keko
  y Precio c/u (el keko pasa bajo el nombre del furni) y las tarjetas van de 2 en 2.
- **Detalle de cada venta**: lote, precio, comisión, lo que entró, costo, ganancia, cuánto
  estuvo publicado, quién la registró y cuándo. **«Ver en el Inventario»** abre Vendido en
  el bloque de ese keko, con el furni desplegado y el lote abierto e iluminado.
  **«Deshacer venta»** pide confirmación (y, si la registró el Sniper, avisa que no la
  vuelve a enviar).
- **Gráfico de ganancia por día** (por semana o por mes en rangos largos): verde lo del
  Sniper, azul lo manual y una barra roja si el día dejó pérdida. Al pasar el ratón, el
  globo del día; con un clic, el libro muestra solo ese día (chip «Día: …»). Si hay
  ventas sin fecha, el gráfico dice que no entran en sus barras.
- **Exportar CSV** de lo que se ve filtrado, para Excel (separado por «;», con coma decimal
  y los acentos correctos). En la app de escritorio abre el «Guardar como» del sistema y
  después ofrece «Mostrar» el archivo; en el navegador se descarga.
- **Ventas por asignar en el historial**: las ventas del Sniper que no casaron con un lote
  van en azul, sin ganancia y sin sumar en los totales, con el motivo y «Asignar a un
  lote…» (el mismo diálogo del Inventario).
- **En vivo**: cuando el Sniper registra ventas, el historial se pone al día solo y las
  ventas nuevas se iluminan un momento.
- **La hora de las ventas que registras a mano**: «Vendido» en el Mercadillo o en
  Publicado y la venta manual guardan la hora en que las registras, si la venta es del día
  de hoy; una venta de otro día queda solo con su fecha, sin inventar la hora. Además
  quedan marcadas como manuales, para distinguirlas de las del Sniper. Las ventas
  anteriores no cambian. Si cambias la fecha de una venta, pierde la hora de aquel día. En
  Vendido, esas ventas muestran «vendida hoy a las HH:MM», como las del Sniper.

### Migraciones de Supabase

- `20261016000000_hora_ventas_manuales.sql` (requiere la `20261015000000`). Hay que
  correrla antes de publicar el Release. Sin ella, la app funciona igual (también el
  Historial), pero las ventas que registras a mano quedan sin hora, como en la 1.8.0.

## [1.8.0] - 2026-10-02

### Añadido

- **Inventario agrupado por furni**. En Comprado, Publicado y Vendido, dentro de cada keko,
  los lotes del mismo furni se juntan en una sola fila con sus totales: unidades, costo,
  compra c/u promedio y el rango de precios («11 lotes · de 21 a 30 c/u»). En Publicado
  muestra los precios de lista, la ganancia y el margen; en Vendido, lo que entró y la
  última venta. Un furni con un solo lote se ve como antes.
- **Desplegable**: al hacer clic en la fila del furni (o en su flecha), sus lotes se abren
  con una animación suave, colgando de una rama y con las mismas columnas. Van en el orden
  en que la base los toma: en Comprado y Publicado, del más antiguo al más nuevo, con la
  marca **«1º en salir»**; en Vendido, la última venta arriba. El detalle de cada lote se
  abre como antes.
- **Franja de precios de compra** (Comprado): cada lote es un punto en el rango de precios
  (más grande cuantas más unidades tiene) y una marca dorada señala el promedio. Al pasar
  el ratón por un punto se ilumina su fila, y al revés.
- **«Abrir todo / Cerrar todo»** en la barra. Al buscar, los furnis que coinciden se abren
  solos. Los furnis que dejas abiertos se recuerdan en ese equipo.
- **Botones del furni**: en Comprado, «Publicar todo» (las unidades en mano de ese keko, de
  la más antigua a la más nueva) y «Vender» (la venta manual con el furni y el keko ya
  elegidos); en Publicado, «Vendido» y «Retirar» en ese keko, como en el Mercadillo y con
  la misma pregunta si el Sniper registra las ventas de ese keko.
- **«Publicar» un solo lote**: dentro de su furni, cada lote publica solo ese lote. Si se
  publica una parte, el lote se divide y la parte publicada conserva su keko; los demás
  lotes del furni no se tocan.
- **Encabezado nuevo de cada keko**, en el Inventario y en el Mercadillo: una dona con los
  furnis del keko, una cápsula con «lotes · und · dinero» (el costo en Comprado; la
  ganancia en Publicado, Vendido y el Mercadillo) y, al pasar el ratón o con el teclado, un
  globo con el dinero de cada furni: dónde está tu inversión, lo que te entraría o de dónde
  vienen tus ingresos. La misma composición pinta una barra de colores en el borde inferior
  de la cabecera. En el Mercadillo, el globo reparte el mismo neto que muestra el detalle de
  cada fila. Con la ventana angosta, la cápsula deja solo los números.

### Cambiado

- La columna de acciones del Inventario es un poco más ancha (210 px en Comprado y 206 en
  Publicado) para que quepan dos botones. Con la ventana angosta, el Inventario mantiene los
  anchos fijos y la tarjeta se desplaza de lado, para que las columnas de los lotes
  coincidan con las del furni.

### Corregido

- En los bloques «Sin keko», el borde punteado dibujaba una línea blanca de 3 px bajo la
  cabecera (desde la 1.6.0).

### Migraciones de Supabase

- Ninguna: esta versión no cambia la base de datos.

## [1.7.0] - 2026-10-02

### Añadido

- **Ventas del Sniper**. El Sniper envía cada venta del mercadillo (evento `venta`, ver
  `docs/INTEGRACION-SNIPER.md`) y la app la registra sola: una unidad pasa de Publicado a
  Vendido **en el keko de la venta**, con el neto y la comisión exactos, sin tocar otros
  kekos ni lo publicado después de la venta. Elige el lote con el mismo número LTD (un LTD
  con otro número nunca se toca), luego el de ese keko antes que lo sin keko, el del mismo
  precio de lista y, entre iguales, el más antiguo. Los reintentos del bot no la cuentan
  dos veces.
- **Inventario › «Por asignar»**: una pestaña azul, con su número, para las ventas que el
  Sniper envió y no casaron con ningún lote (el furni no está registrado, no hay nada
  publicado en ese keko, solo hay LTD con otro número o lo publicado es posterior a la
  venta). Cada una dice cuándo fue, en qué keko, el furni, el precio con su neto y por qué
  no se asignó. «Asignar a un lote…» muestra los lotes publicados que valen (los del keko
  de la venta y los sin keko) con lo que entra y la ganancia; «Descartar» la saca de la
  bandeja sin registrarla. Una venta por asignar se aplica sola cuando llega la
  publicación que faltaba. El menú muestra un número azul junto a Inventario.
- **«Vendido · Sniper»**: en la pestaña Vendido, lo que registró el Sniper lleva esa
  etiqueta y, bajo el nombre, la hora de la venta («vendida hoy a las 18:42»). El detalle
  del lote muestra la fecha con hora y quién la registró (el Sniper y su VPS, o tú).
- **Aviso antes de vender a mano** en un keko cuyas ventas registra el Sniper («Vendido»
  en el Mercadillo y en Publicado): explica que, si el Sniper también la envía, se contará
  dos veces, y deja seguir con «Registrar a mano igual». En los kekos manuales y en lo sin
  keko se abre directo, como antes.
- **Avisos de ventas**. Dentro de la app: «Vendido en Keko: 1 × Furni a 117 cr · +24 cr de
  ganancia», con «Ver» si alguna quedó por asignar. Con la app minimizada, una notificación
  de Windows (o el Dock en Mac) por keko; varias ventas seguidas llegan en un solo aviso, y
  el siguiente, si llega antes de 2 minutos, sin sonido. El clic abre Vendido de ese keko,
  o «Por asignar». Se apaga en **Ajustes → Notificaciones → Ventas del Sniper**.
- El evento `publicar` del Sniper acepta `fecha`: la hora en que Habbo confirmó la
  publicación, que pasa a ser la hora de publicación del lote (así una venta nunca casa
  con algo publicado después).
- Modo demo: botones «Venta» y «Venta por asignar» en Ajustes para simular las ventas del
  Sniper.

### Corregido

- **Una retirada del Sniper ya no toma lotes de otro keko**. Al recuperar una oferta, la
  base tomaba lo publicado del Sniper más antiguo de cualquier keko: con dos Snipers, una
  retirada en uno podía devolver a Comprado un lote del otro. Ahora toma de su keko y luego
  de lo sin keko.
- «Revertir venta» limpia también quién la registró y su hora, y la limpieza profunda de un
  token borra sus ventas por asignar.
- El modo demo vuelve a aplicar una migración si su archivo cambió (antes las recordaba
  solo por nombre y se quedaba con la versión vieja).

### Migraciones de Supabase

- `20261015000000_ventas_sniper.sql` (requiere la `20261014000000`). Hay que correrla
  **antes de publicar** el Release y antes de activar el envío de ventas en el Sniper: sin
  ella, la base rechaza las ventas y la app no muestra «Por asignar» (todo lo demás
  funciona como en la 1.6.1).
- Después de instalarla, marca a mano las ventas anteriores que el Sniper no envió, hasta
  que el Mercadillo de cada keko coincida con lo que tienes en venta en Habbo.

## [1.6.1] - 2026-09-30

### Añadido

- **Errores visibles y fáciles de enviar**. Todo error queda registrado durante la sesión
  con su detalle y se ve en una ventana fija («Errores de esta sesión»): el último error
  destacado y un informe completo (versión, equipo, estado de las migraciones y cada error
  con la petición, el código y dónde falló) en un recuadro seleccionable, con «Copiar
  detalles». Se abre desde un botón rojo en la cabecera (aparece cuando hay errores) o con
  «Ver detalles» en el aviso de error, que ahora dura más. En la app de escritorio copia al
  portapapeles del sistema.
- Los errores inesperados del servidor local traen **dónde** fallaron (archivo y línea), sin
  la carpeta de instalación, que lleva el nombre del usuario del equipo.
- **Registro de errores en un archivo**: `registro-errores.log`, en la carpeta de datos de
  la app. Anota una línea al arrancar (versión y sistema), los errores del servidor local
  que no son del usuario (inesperados, sin conexión, Supabase sin respuesta, base sin
  esquema) y los que ve la interfaz (secciones, bloques o filas que no se pudieron dibujar,
  peticiones sin respuesta). Tacha tokens y claves, recorta las rutas y, al pasar de ~1 MB,
  guarda el anterior como `registro-errores.anterior.log`. La ventana de errores lo indica
  y, en la app de escritorio, tiene «Abrir la carpeta».

### Corregido

- **Adiós al spinner infinito al abrir la app**. Si la carga inicial fallaba, la app se
  quedaba cargando para siempre y solo mostraba un aviso de 4 segundos (o nada, si la
  petición no respondía). Ahora abre la ventana «No se pudieron cargar tus datos» con el
  detalle, «Copiar detalles» y «Reintentar», y la sección muestra lo mismo si la cierras.
  Cada petición de la carga tiene un tiempo máximo de 30 s: si no responde, es un error
  visible. Si falla una recarga posterior, se conservan los datos que había.
- **Una sección que falla ya no tumba la app**. Si algo falla al dibujar una sección (por
  ejemplo, un lote con un dato raro), solo esa sección lo dice, con su mensaje, «Ver y
  copiar detalles» y «Reintentar»; el menú y las demás secciones siguen funcionando.
- La Auditoría ya no se queda girando si su primera carga falla: muestra el motivo y
  «Reintentar».
- **El servidor local ya no espera a Supabase sin fin**. Cada petición a Supabase espera
  como mucho 25 s (menos que la ventana, que espera 30): pasado ese tiempo se corta y el
  error lo dice claro («Supabase no respondió en 25 s. Revisa tu internet o si tu proyecto
  está pausado o muy lento»), sin reintentos que multipliquen la espera. Un fallo de red
  también se explica en claro («No se pudo conectar con Supabase»).
- **Cada sección carga lo suyo**. El resumen, los furnis, los lotes y lo «por revisar»
  llegan por separado, y cada sección espera solo lo que usa: si falla una parte, solo las
  secciones que la necesitan lo dicen («No se pudo cargar: tus lotes»), con el detalle y
  «Reintentar»; las demás funcionan. Cada parte se muestra en cuanto llega.
- **Ajustes siempre disponible**, aunque no llegue ningún dato: desde ahí se puede revisar
  la conexión, la cuenta o la versión.
- **Un lote o un keko con un dato raro ya no tapan el resto**. En el Inventario y el
  Mercadillo, cada tarjeta de keko y cada fila tienen su propia barrera: si una falla, solo
  ella dice «no se pudo mostrar» (con «Detalles» y «Reintentar») y lo demás se ve normal.
- Los errores internos al dibujar se explican en lenguaje claro (por ejemplo «un dato con
  formato inesperado»), con su código original en el detalle.

## [1.6.0] - 2026-09-29

### Añadido

- **Inventario y Mercadillo por keko**. Las dos vistas se dividen en una tarjeta por keko:
  primero los kekos manuales (del más antiguo al más nuevo), luego los de los Snipers
  (también por antigüedad) y al final lo que no tiene keko. Ninguna tarjeta se pliega ni
  se recorta: todo se ve haciendo scroll. La cabecera de cada keko lleva su cabeza de
  Habbo.es (o su inicial), si es manual o de qué Sniper, desde cuándo existe y el resumen
  de la pestaña (lotes, unidades y costo; o la ganancia esperada o realizada), con las
  compras «por revisar» en ámbar. Al bajar, la cabecera y la fila de títulos se quedan
  arriba hasta que llega el siguiente keko; con sitio para todas las columnas, las de
  todos los bloques quedan alineadas. Arriba, «Ir a» salta a cualquier keko y marca el que
  estás viendo. Los kekos sin nada en esa pestaña se nombran en una línea al final.
- **«+ Compra» en cada keko** (pestaña Comprado): abre la compra con ese keko ya elegido.

### Cambiado

- En la pestaña Publicado del Inventario la etiqueta dice solo «Publicado»: el precio de
  lista ya está en «Venta c/u». El detalle de un lote ya no repite su keko.
- En el Mercadillo, cada fila resume un furni **en ese keko**, y el detalle muestra la
  comisión pagada y la ganancia realizada en ese keko.

### Corregido

- **Las partes de un lote ya no pierden su keko**. Desde la 1.1.0, al publicar, vender o
  retirar **una parte** de un lote, o al separar una unidad LTD, la fila nueva nacía sin
  keko (lo publicado o vendido de una parte aparecía como «sin keko» y la unidad LTD
  separada contaba como «sin keko» en la Auditoría). Ahora conservan el keko de su lote, y
  al volver a Comprado solo se juntan con su lote de origen si sigue en el mismo keko. La
  migración devuelve su keko a lo publicado y vendido que lo había perdido; lo que está en
  mano sin keko se sigue asignando en la Auditoría, como hasta ahora.
- **«Publicar», «Vendido» y «Retirar» de un furni solo tocan un keko**. Antes tomaban
  unidades de cualquier keko (las más antiguas primero), aunque estuvieran en otra cuenta
  de Habbo. Ahora actúan sobre el keko desde donde se pulsan (ver *Inventario y Mercadillo
  por keko*).

### Migraciones de Supabase

- `20261014000000_inventario_por_keko.sql` (requiere la `20261013000000`). Sin ella, la
  app muestra igual los bloques por keko; publicar, vender o retirar desde un keko
  funciona si ese furni no tiene lotes en otro keko, y si los tiene pide instalarla (sin
  ella la base tomaría unidades de otro keko).

## [1.5.2] - 2026-09-29

### Corregido

- **Auditoría: «Vinieron de otro keko» ya no se inventa un origen**. Con un sobrante, la
  bandeja ofrecía «Volvieron de <keko> (N allá)» por **cada** otro keko que tuviera
  unidades de ese furni en la app, incluidos los kekos manuales. Era una conjetura escrita
  como un hecho (p. ej. «Volvieron de zBodega (10 allá)» en un sobrante de -DemoNoche, con zBodega
  como keko manual) y pulsarla por error descuadraba el stock de ese keko. Ahora solo se
  sugiere con **evidencia**: el otro keko tiene Sniper y su propia foto dice que allí
  faltan unidades de ese furni («Vinieron de KekoB (allá faltan 2)»). Para lo demás hay un
  botón neutro, «Vinieron de otro keko…», que abre un formulario donde eliges el keko de
  origen (los manuales, marcados como tales) y la cantidad.

### Migraciones de Supabase

- `20261013000000_origen_con_evidencia.sql` (requiere la `20261012000000`). Sin ella,
  ningún keko llega con evidencia: todos los orígenes se eligen en el formulario.

## [1.5.1] - 2026-09-29

### Cambiado

- **Auditoría: «Quitar de la auditoría» donde se entiende**. Afecta a todo el furni, así
  que su lugar depende de cuántas líneas de costo tenga: sin costos del Sniper, en la misma
  fila que «+ Registrar entrada», a la derecha; con un solo tramo, en la misma línea del
  tramo, junto a su «+»; con varios tramos, en la cabecera del furni, junto al «+N» (al pie
  de la última línea parecía que quitaba solo ese tramo). Ya no ocupa una fila propia. Es
  un botón secundario (gris) con el ícono «−».
- **Resumen: la tasa del Lingo es un dato fijo** («50 cr» con un candado): en Habbo.es un
  Lingo vale 50 cr, así que ya no se edita. La lógica sigue intacta (estado, guardado y la
  ruta de la tasa, para darle otro uso más adelante) y los cálculos usan la tasa guardada;
  si alguna vez guardaste otra, la tarjeta lo avisa y ofrece «Usar 50 cr». La etiqueta de
  la cabecera ya no dice que se cambia en el Resumen.

### Corregido

- **Workflow de GitHub (Instaladores)**: al publicar el borrador, GitHub crea la etiqueta
  `v<versión>` y esa etiqueta volvía a disparar el workflow: compilaba Windows y Mac otra
  vez y el trabajo `publicar` fallaba con «La version vX ya esta publicada». Pasaba en cada
  versión desde la 1.0.0. Ahora un primer trabajo, `revisar`, pregunta a GitHub si esa
  versión ya está publicada: si la ejecución la disparó la etiqueta, termina en verde sin
  compilar nada; si se pidió a mano (Run workflow) una versión ya publicada, falla ahí
  mismo, antes de gastar minutos en compilar. Una etiqueta que no coincide con el
  `package.json` también se rechaza al inicio. Los borradores anteriores se buscan en todas
  las páginas de Releases (antes, solo en las 30 primeras).

## [1.5.0] - 2026-09-29

### Agregado

- **Eliminar tokens con limpieza profunda**: al eliminar un token revocado (o todos), el
  modal deja elegir entre el **borrado simple** (solo el token; se conserva lo que envió su
  Sniper, como hasta ahora) y la **limpieza profunda**: el token y todos los datos de su
  keko (lotes en mano, publicados y vendidos, la foto del inventario, las exclusiones de la
  auditoría, su registro como keko manual) más el historial de eventos de ese token. Antes
  de confirmar, el modal muestra cuánto se borra y pide marcar «Entiendo». Un keko es una
  cuenta de Habbo: su nombre no distingue mayúsculas.
- **Regla de seguridad**: la limpieza profunda se bloquea, y el modal explica por qué, si el
  keko tiene algún token **activo** (su Sniper sigue gestionando ese inventario). La base lo
  vuelve a comprobar en la misma transacción que borra, con los tokens bloqueados: si algo
  cambió con el modal abierto, se niega sin borrar nada.

### Migraciones de Supabase

- `20261012000000_limpieza_tokens.sql` (requiere la `20261011000000`). Sin ella, el borrado
  simple funciona igual y la limpieza profunda pide instalarla.

## [1.4.0] - 2026-09-29

### Agregado

- **Costos por tramo en la Auditoría**: el Sniper manda un elemento por cada precio de
  compra del mismo furni (uno por lote de su cartera) y la bandeja muestra una línea por
  tramo («2 unidades a 1.500 cr c/u»), cada una con su propia entrada a su costo exacto, más
  una línea para lo que sobra sin costo conocido. Cada lote que la app ya tiene en ese keko
  se descuenta del tramo con su mismo costo, y lo que explican las unidades sin keko
  («Son de este keko») no se propone.
- **Eliminar tokens revocados**: en Ajustes, cada token revocado tiene una papelera para
  borrarlo de la base de datos, y con dos o más, «Eliminar los N revocados». Un token activo
  no se puede eliminar (primero se revoca). Lo que envió ese sniper se conserva.
- **Auditoría en vivo**: la foto del inventario que envía cada sniper llega al instante
  (Supabase Realtime, migración `20261011000000`). El número del menú y la vista de
  Auditoría se ponen al día solos, y si aparecen diferencias **nuevas** (un furni que
  cuadraba y ya no, o una diferencia que creció), un aviso lo dice. La misma foto repetida
  (el Sniper la reenvía tras cada tanda), resolver diferencias o lo que ya había al abrir la
  app no avisan.
- **Notificaciones del sistema (Windows)**: si la app está minimizada o en segundo plano,
  las diferencias nuevas de la Auditoría y un catálogo de Habbo.es con furnis nuevos llegan
  como notificación de Windows, con el nombre y el ícono de la app. Al hacer clic, la
  ventana vuelve al frente y abre la Auditoría de ese keko. Si estás mirando la app, no
  sale ninguna. Dos avisos del mismo keko en menos de 2 minutos: el segundo reemplaza al
  primero, sin sonido. El proceso usa el mismo AUMID que el acceso directo del instalador
  (el `appId`).
- **Avisos en el Dock (Mac)**: sin firma de código, macOS no muestra notificaciones de la
  app, así que el aviso es el Dock: el ícono rebota una vez y muestra un globo con los
  avisos sin ver (los de un mismo keko cuentan una vez). Al volver a la app, o al hacer clic
  en el ícono del Dock, el globo desaparece y la ventana vuelve al frente (también si estaba
  minimizada).
- **Ajustes → Notificaciones**: interruptores para las diferencias de la Auditoría y los
  furnis nuevos del catálogo (encendidos por defecto; se guardan en este equipo), el estado
  de la auditoría en vivo (o el aviso de que falta la migración `20261011000000`) y
  «Enviar una de prueba», que sale aunque estés mirando la app, para comprobar que Windows
  muestra el nombre y el ícono de Habbo Inventario.

### Cambiado

- **«Comparar de nuevo»** en la Auditoría gira mientras trabaja, vuelve a pedir la
  comparación a la base y recarga los datos de la app (nombres, lotes y el número del menú);
  al terminar, un aviso dice cómo quedó. También aparece cuando aún no llegó ningún
  inventario.
- **Catálogo de Habbo.es automático**: cada vez que se abre la app (y cada 6 h mientras
  siga abierta) busca en segundo plano si Habbo.es publicó un catálogo nuevo, leyendo solo
  su versión; lo descarga únicamente si cambió. Si eso cambia nombres o íconos de tus
  furnis, la app recarga sus datos sin avisar. Antes solo se refrescaba si tenía más de
  24 h o con el botón de Ajustes.
- Modo demo: el inventario simulado manda un elemento por cada precio de compra, como el
  Sniper: el primer furni trae un sobrante con un lote fundido (`costo_medio`), otro tramo
  y una unidad sin costo, y los números LTD de cada furni van en su primer elemento.

### Migraciones de Supabase

- `20261010000000_costos_por_tramo.sql` (requiere la `20261009000000`). Ejecútala **antes**
  de publicar esta versión. Sin ella, los elementos por costo entran igual y la bandeja
  propone su promedio como en la 1.3.0.
- `20261011000000_inventario_en_vivo.sql` (requiere la `20261010000000`). Publica
  `inventario_habbo` en Realtime. Sin ella, la Auditoría no se pone al día sola ni avisa
  (se ve al abrirla o con «Comparar de nuevo»).

## [1.3.0] - 2026-09-29

### Agregado

- **Costos del Sniper en la Auditoría**: el Sniper envía lo que costó cada furni según su
  cartera (FIFO) y la bandeja lo usa al registrar la entrada de un sobrante o de un furni
  no registrado: cantidad y costo ya propuestos. El costo solo se propone para las
  unidades que el Sniper conoce (si sobran 3 y conoce 2, propone 2; las demás van aparte)
  y, si es un promedio de lotes a precios distintos, lo avisa: «El precio es un promedio
  calculado (FIFO)».
- **Ventana de novedades**: la primera vez que abres la app después de una actualización,
  una ventana cuenta lo nuevo de esa versión, en palabras sencillas. Sale una sola vez por
  versión. Esta primera trae también lo de la 1.2.0, que se publicó antes de que existiera.

### Cambiado

- Modo demo: el inventario simulado solo incluye lo del keko del Sniper y lo sin keko (lo
  de los kekos manuales está en otra cuenta), trae costos y siempre muestra un furni sin
  registrar.

### Migraciones de Supabase

- `20261009000000_costos_auditoria.sql` (requiere la `20261008000000`). Ejecútala **antes**
  de publicar esta versión. Sin ella, el inventario del Sniper con costos entra igual (la
  base los ignora) y la bandeja no propone costo.

## [1.2.0] - 2026-09-29

### Agregado

- **Kekos manuales**: registra en **Ajustes → Kekos** las cuentas de Habbo sin Sniper (una
  bodega, un keko de tradeos). Nunca se auditan, así que sus furnis no aparecen en las
  auditorías de tus snipers. Se pueden renombrar (sus lotes cambian con ellos) y borrar
  cuando ya no les quedan unidades.
- **«+ Compra» pide el keko** (obligatorio): los de tus snipers y los manuales, con
  «Nuevo keko manual…» para crearlo ahí mismo. Queda elegido el último que usaste.
- **«Venta» pide de qué keko salen** las unidades y solo ofrece lo de ese keko, para no
  descontar unidades de un keko con Sniper. Desde «Vender» en un lote, el keko es el suyo.
- **Asignar unidades sin keko**: lo que estaba en mano sin keko (compras manuales, Excel o
  del Sniper antes de su primer inventario) se ordena por furni, con casillas y cantidad,
  enviando cada tanda al keko que corresponda.

### Cambiado

- **Ajustes → Conexión con SniperMercadillo** muestra los tres datos que pide el Sniper,
  con los mismos nombres que su ⚙️ Ajustes: **URL del proyecto** y **clave pública**, cada
  una con su botón de copiar, y el token de cada VPS. Antes mostraba la dirección completa
  del endpoint, y pegarla en «URL del proyecto» hacía que todo envío del bot respondiera
  404. La dirección completa sigue en «Ejemplo de envío».
- La tabla de tokens muestra el **keko** que aprendió cada sniper.
- El keko que se escribe en «¿En qué keko están?» de la Auditoría queda registrado como
  keko manual.

### Migraciones de Supabase

- `20261008000000_kekos_manuales.sql` (requiere la `20261007000000`). Ejecútala **antes**
  de publicar esta versión. Sin ella, la app sigue funcionando como la 1.1.0: «+ Compra»
  y «Venta» no piden keko y Ajustes avisa que falta.

## [1.1.0] - 2026-09-28

### Agregado

- **Auditoría del inventario de Habbo**: cada sniper envía el inventario completo de su
  keko al iniciar sesión (`auditar_inventario`) y la app lo compara en vivo con lo que
  tiene en mano, mostrando solo las diferencias:
  - **Sobrantes**: «Son de este keko» (lotes sin keko asignado, sin pedir costo),
    «Volvieron de otro keko», entrada con costo o «Quitar de la auditoría».
  - **Faltantes**: «Las vendí…» (sale de los lotes de ese keko), «Están en otro keko»
    o borrar.
  - **LTD con otro número de serie**: corregir el número con un clic.
  - **Furnis sin registrar** (decoración, regalos, un tradeo olvidado): lista plegada
    para agregarlos con costo o quitarlos de la auditoría. Una exclusión vale mientras
    su cantidad no cambie.
  - **Unidades sin keko** que sobran: moverlas al keko donde están o borrarlas.
- **Kekos**: cada lote sabe en qué keko de Habbo está. El Sniper aprende su keko: sus
  compras quedan ahí, publica primero lo de ese keko y lo recuperado vuelve a él. El
  detalle del lote en el Inventario muestra su keko.
- Modo demo: «Inventario» en Ajustes simula el envío del inventario de un keko.

### Corregido

- Conectar con Supabase fallaba con «Invalid path specified in request URL» si la
  Project URL se pegaba con `/rest/v1/` (como la muestra el panel de Supabase). Ahora la
  app deja solo la dirección base del proyecto, también en una conexión ya guardada.
- Con un proyecto de Supabase recién creado (sin tablas), el asistente se quedaba en
  «Conectar» con el error «Could not find the table 'public.compras'». Ahora reconoce
  la base vacía y pasa al paso de instalarla.
- Si una prueba de `npm run verificar` falla, la suite termina con error en vez de
  quedar esperando.

### Migraciones de Supabase

Ejecutar `20261007000000_auditoria_inventario.sql` (la app lo avisa y permite copiarla
desde el aviso ámbar). Sin ella, la auditoría no está disponible; el resto funciona igual.

## [1.0.0] - 2026-09-28

Primera versión pública. Funciona solo con el hotel **Habbo.es**.

### Agregado

- **Inventario por lotes** en tres estados: Comprado (en mano), Publicado (en el
  mercadillo) y Vendido. Lo que está en mano solo tiene costo; el precio, la ganancia y
  el margen aparecen al publicar o al vender. Vender una parte divide el lote y congela
  el precio real de venta.
- **Comisión exacta del mercadillo de Habbo.es**: `⌈(p² + 16000·p) / 800000⌉`, igual en
  la interfaz y en la base. La ganancia esperada y la realizada son netas, y la app
  calcula el precio de lista mínimo para no perder.
- **Publicar y retirar a mano**, por lote o por furni (lo más antiguo primero, FIFO). Al
  publicar se puede escribir el precio de lista o el neto que quieres recibir.
- **Mercadillo**: solo lo publicado, con **Vendido** y **Retirar** en cada fila (por
  precio de lista si hay varios).
- **Ventas manuales** fuera del Sniper: tradeos (sin comisión, en créditos o lingos) y
  ventas desde otro keko en el mercadillo (se guarda el neto).
- **Conexión con SniperMercadillo**: los snipers de los VPS envían compras,
  publicaciones y recuperaciones directo a Supabase con un token por VPS (revocable;
  en la base solo queda su huella). La app las recibe al instante y las muestra en
  «Llegaron del Sniper» para revisarlas.
- **LTD**: número de serie junto al nombre (#45). Un LTD es siempre una sola unidad.
- **Resumen**: la ganancia esperada sale solo de lo publicado; aparte, lo que tienes en
  mano (unidades y costo), las ventas realizadas y las alertas de lo publicado con
  pérdida. Incluye la tasa del lingo.
- **Importar desde Excel** (hojas Inventario, Mercadillo y Resumen), con los nombres
  corregidos al oficial de Habbo.es.
- **Catálogo oficial de Habbo.es**: buscador de furnis con nombres e iconos.
- **Seguridad**: seguridad por filas (RLS) en Supabase, sesión cifrada con la llave del
  sistema operativo y rechazo de la clave `service_role`.
- **Modo demo** con una base local, para probar sin Supabase.
- **Asistente de configuración** al abrir la app por primera vez: crear el proyecto de
  Supabase, conectar la app, instalar la base (copia cada migración con un clic y
  detecta cuáles faltan usando solo la clave pública) y crear tu usuario. Si una
  actualización trae una migración nueva que aún no ejecutaste, la app lo avisa y
  abre la misma lista.
- **Instaladores** para Windows (x64) y macOS (Apple Silicon e Intel).
- **Actualizaciones automáticas** desde GitHub Releases: al abrirse, la app busca una
  versión nueva y la instala. En Ajustes → Versión también se puede buscar a mano.

### Migraciones de Supabase

Instalación nueva: ejecutar en orden todos los archivos de `supabase/migrations/`, de
`20260927000000_esquema_inicial.sql` a `20261006000000_numero_ltd.sql`.

[1.8.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/xJp-P/Habbo-inventario/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/xJp-P/Habbo-inventario/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/xJp-P/Habbo-inventario/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/xJp-P/Habbo-inventario/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/xJp-P/Habbo-inventario/releases/tag/v1.0.0
