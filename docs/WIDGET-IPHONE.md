# Widget del iPhone

Tu ganancia, lo que tienes a la venta y tus kekos, en la pantalla de inicio de tu iPhone. Es **opcional** y **gratis**, y solo **lee**: desde el widget nadie puede cambiar nada.

<p align="center">
  <img src="img/widget/iphone-listo.webp" width="250" alt="Un iPhone con el widget grande de Habbo Inventario en la pantalla de inicio">
</p>

*Todas las imágenes de esta guía usan datos inventados. Las pantallas del iPhone son dibujos: en el tuyo pueden cambiar un poco según la versión de iOS.*

## Contenido

- [Antes de empezar](#antes-de-empezar)
- [Paso 1: tu Supabase](#paso-1-tu-supabase)
- [Paso 2: el script](#paso-2-el-script)
- [Paso 3: conectar el iPhone](#paso-3-conectar-el-iphone)
- [Paso 4: el widget en la pantalla de inicio](#paso-4-el-widget-en-la-pantalla-de-inicio)
- [Los botones y qué significa cada dato](#los-botones-y-qué-significa-cada-dato)
- [Actualizar el widget](#actualizar-el-widget)
- [Más de un iPhone, cambiar de teléfono o quitarlo](#más-de-un-iphone-cambiar-de-teléfono-o-quitarlo)
- [Privacidad y seguridad](#privacidad-y-seguridad)
- [Problemas comunes](#problemas-comunes)

## Antes de empezar

| Necesitas | Detalle |
|---|---|
| Un iPhone | Con iOS 17 o posterior |
| **Scriptable** <img src="img/widget/scriptable.jpg" width="22" alt="Ícono de Scriptable"> | Una app gratuita que muestra widgets hechos con un script: [App Store](https://apps.apple.com/es/app/scriptable/id1405459188) |
| **Habbo Inventario** al día | En tu PC o tu Mac, ya conectada a tu Supabase |

Todo se hace desde la app, en **Ajustes › Widget del iPhone**. Pulsa **Configurar el widget** y sigue los cuatro pasos.

<p align="center">
  <img src="img/widget/app-tarjeta.webp" width="640" alt="La tarjeta «Widget del iPhone» en Ajustes, con el botón «Configurar el widget»">
</p>

## Paso 1: tu Supabase

El widget necesita que tu base tenga una función que le dé el resumen. Se instala una sola vez: la app copia todo junto.

<p align="center">
  <img src="img/widget/app-paso-1.webp" width="520" alt="El primer paso del asistente: copiar el SQL y abrir el SQL Editor">
</p>

1. Pulsa **Copiar el SQL**.
2. Pulsa **Abrir el SQL Editor**: se abre tu proyecto de Supabase en el navegador.
3. Pega el texto y pulsa **Run**. Si Supabase pide confirmar, acepta con **Run this query**.

<p align="center">
  <img src="img/widget/supabase-sql.webp" width="640" alt="El SQL Editor de Supabase con el SQL pegado, el botón «Run» y la respuesta «Success. No rows returned»">
</p>

**Cómo saber que quedó bien:** Supabase responde *Success. No rows returned* y, en unos segundos, la app lo detecta sola y activa **Siguiente**.

> Son las migraciones 26 ([`20261022000000_resumen_widget.sql`](../supabase/migrations/20261022000000_resumen_widget.sql)) y 27 ([`20261023000000_periodos_widget.sql`](../supabase/migrations/20261023000000_periodos_widget.sql)). Son opcionales: no cambian tus lotes ni tus ventas, y si no usas el widget no las necesitas.

## Paso 2: el script

El script es el programa que dibuja el widget dentro de Scriptable. No trae datos de nadie.

<p align="center">
  <img src="img/widget/iphone-script.webp" width="820" alt="Tres pantallas: instalar Scriptable, tocar el botón + y pegar el script con el nombre HabboInventario">
</p>

1. Instala **Scriptable** desde la [App Store](https://apps.apple.com/es/app/scriptable/id1405459188).
2. En el iPhone, abre [**HabboInventario.js**](https://github.com/xJp-P/Habbo-inventario/blob/main/scripts/widget/HabboInventario.js) y toca el botón de copiar (dos cuadrados, *Copy raw file*).
   Si no lo ves, abre [la versión en texto](https://raw.githubusercontent.com/xJp-P/Habbo-inventario/main/scripts/widget/HabboInventario.js), mantén pulsado el texto y toca **Seleccionar todo** y **Copiar**.
3. En Scriptable, toca **+** y pega el script.
4. Toca el nombre, arriba, y cámbialo por:

   ```
   HabboInventario
   ```

> [!IMPORTANT]
> **El nombre debe ser exactamente `HabboInventario`**: con las dos mayúsculas y sin espacios. Con otro nombre, el código QR del paso 3 no lo encuentra.

**Desde un Mac** con la misma cuenta de Apple que tu iPhone es más corto: en el asistente pulsa **Copiar el script** y pégalo directo en Scriptable.

¿Ya lo tenías y quieres la versión nueva? Mira [Actualizar el widget](#actualizar-el-widget).

## Paso 3: conectar el iPhone

El widget necesita tres datos: la dirección de tu proyecto, su clave pública y un token. La app se los pasa todos juntos con un código QR.

<p align="center">
  <img src="img/widget/app-paso-3.webp" width="520" alt="El asistente con el código QR tapado y el botón «Mostrar»">
</p>

1. Ponle un nombre a tu iPhone y pulsa **Crear**.
2. Pulsa **Mostrar** para ver el código.
3. En el iPhone, abre la **Cámara**, apunta al código y toca **Abrir en Scriptable**.
4. Revisa que la dirección sea la de tu proyecto y toca **Conectar**.

<p align="center">
  <img src="img/widget/iphone-conectar.webp" width="820" alt="Tres pantallas: la cámara leyendo el código, la pregunta «¿Conectar este iPhone?» y el widget con los datos">
</p>

**Cómo saber que quedó bien:** en el iPhone sale el widget con tus datos y, en la app, el código desaparece y dice que tu iPhone ya está conectado.

> [!WARNING]
> El código es como una contraseña: no le tomes captura ni lo compartas. La app no lo guarda ni lo vuelve a mostrar.

### Si la cámara no funciona: a mano

En el asistente, abre **¿No funciona la cámara? Pasa los datos a mano**. En el iPhone, toca `HabboInventario` en Scriptable: te pide los mismos tres datos, en el mismo orden.

| Desde | Cómo pasarlos |
|---|---|
| **Mac** | Pulsa **Copiar** en cada dato y pégalo en el iPhone. Con la misma cuenta de Apple, los dos comparten lo que copias |
| **Windows** | Entra a [icloud.com](https://www.icloud.com/notes), pega los tres datos en una nota, ábrela en el iPhone y **bórrala al terminar** |

No los mandes por un chat ni por correo.

## Paso 4: el widget en la pantalla de inicio

<p align="center">
  <img src="img/widget/iphone-widget.webp" width="820" alt="Tres pantallas: Editar y Agregar widget, elegir Scriptable en tamaño grande y escoger el script HabboInventario">
</p>

1. Mantén pulsado un espacio vacío de la pantalla de inicio. Toca **Editar** y **Agregar widget** (en iOS 17, el botón **+**).
2. Busca **Scriptable**, desliza hasta el tamaño **grande** y toca **Agregar widget**.
3. Mantén pulsado el widget, toca **Editar widget** y en **Script** elige `HabboInventario`.

En algunos iPhone dice *Añadir* en vez de *Agregar*: es lo mismo.

El tamaño **mediano** muestra solo la ganancia y sus botones, sin los kekos. El pequeño no alcanza.

<p align="center">
  <img src="img/widget/widget-mediano.webp" width="338" alt="El widget en tamaño mediano">
</p>

## Los botones y qué significa cada dato

<p align="center">
  <img src="../public/img/widget-ejemplo.webp" width="338" alt="El widget en tamaño grande, en 30 días, con tres kekos de ejemplo">
</p>

Arriba hay cuatro botones. Toca uno y el widget cambia ahí mismo, sin abrir Scriptable. Tu iPhone recuerda el último que elegiste.

| Botón | Qué muestra |
|---|---|
| **Hoy** | Lo que ganaste hoy y, debajo, lo de ayer. La gráfica son los últimos 7 días |
| **7 días** y **30 días** | Lo que ganaste en esos días y cuánto más o menos que en los anteriores. Cada barra es un día |
| **Todo** | Todo lo que has ganado desde el principio, repartido en 60 barras como mucho. Incluye las ventas que importaste de Excel sin fecha |

<p align="center">
  <img src="img/widget/widget-periodos.webp" width="700" alt="El mismo widget con el botón «Hoy» y con el botón «Todo»">
</p>

| Dato | Qué es |
|---|---|
| La cifra grande | La ganancia de tus ventas en el período elegido. Debajo, cuántas fueron y con qué margen |
| Al lado de la cifra | Lo que pide atención: ofertas caducadas, las que caducan hoy o ventas por asignar. Si no hay nada, *Todo en orden* |
| La gráfica | La última barra, la más viva, es la de hoy. Las pérdidas salen en rojo, hacia abajo |
| **En juego** | Lo que te costó todo lo que tienes. La banda lo reparte entre lo que está por revisar, en mano y publicado |
| **Por vender** | La ganancia que te queda si se vende todo lo publicado, ya sin la comisión |
| **Kekos** | Lo que ganó cada uno en el período elegido. Primero los conectados; salen cinco como mucho (cuatro en los iPhone pequeños) |
| **Conectado**, **Salió…** | Lo que dice el perfil público de Habbo.es. Si está oculto, *Activo* es la última señal de su Sniper |

Las cifras son las mismas del **Resumen** de la app, en créditos (**c**) y en lingos (**L**).

**Siempre es oscuro**, también si tu iPhone está en modo claro.

**Cada cuánto se actualiza:** lo decide el iPhone. Suele ser cada 15 minutos o más, y de noche casi no lo hace. Para verlo al momento, abre `HabboInventario` en Scriptable y toca **Ver el widget**.

## Actualizar el widget

Si ya lo tenías y salió una versión nueva, la app te avisa en **Ajustes › Widget del iPhone**. Pulsa **Actualizar el widget** y sigue los dos pasos. Tu conexión se conserva: no hay que escanear nada.

<p align="center">
  <img src="img/widget/app-actualizar.webp" width="640" alt="La tarjeta avisa que hay una versión nueva del widget, con el botón «Actualizar el widget»">
</p>

1. **El script.** En el iPhone, abre [**HabboInventario.js**](https://github.com/xJp-P/Habbo-inventario/blob/main/scripts/widget/HabboInventario.js) y toca el botón de copiar (dos cuadrados, *Copy raw file*). En Scriptable, toca los tres puntos de `HabboInventario`, selecciona todo, bórralo y pega el nuevo. Deja el mismo nombre y toca **Done**. Si tienes varios iPhone, hazlo en cada uno.
2. **Tu Supabase.** En la app, pulsa **Copiar el SQL** y **Abrir el SQL Editor**, pega el texto y pulsa **Run**. Cuando la app lo detecte, el aviso desaparece.

Los botones salen la próxima vez que el widget se actualice. Si solo cambias el script, funciona igual, pero sin el botón **Todo**, y en **7 días** los kekos muestran lo de hoy.

## Más de un iPhone, cambiar de teléfono o quitarlo

Cada iPhone usa su propio token. En **Ajustes › Widget del iPhone** ves cuáles tienes y cuándo leyó cada uno.

<p align="center">
  <img src="img/widget/app-en-uso.webp" width="640" alt="La lista de tus iPhone, con la última lectura y el botón «Revocar»">
</p>

| Quieres | Haz esto |
|---|---|
| Agregar otro iPhone | **Agregar un iPhone** y repite los pasos 2, 3 y 4 en ese teléfono |
| Conectar a otro proyecto | Crea un token en la app de ese proyecto y escanea su código. El iPhone avisa que reemplaza la conexión anterior |
| Perdiste el teléfono | **Revocar**: deja de leer al instante |
| Quitarlo del todo | **Revocar**, borrar el widget y borrar el script en Scriptable |

## Privacidad y seguridad

| Pregunta | Respuesta |
|---|---|
| ¿Qué puede ver quien tenga un token? | El resumen: tus montos, los nombres de tus kekos y de tus Snipers, y tu última venta |
| ¿Y qué puede hacer? | Nada más. No puede cambiar datos ni leer el resto de tu base, y ese token tampoco sirve para un Sniper |
| ¿Dónde se guardan los datos? | En el llavero (Keychain) de tu iPhone. En tu Supabase queda solo la huella del token, no el token |
| ¿La app guarda el código QR? | No. Existe solo mientras lo ves en pantalla |
| ¿Se puede usar la clave secreta de Supabase? | No: la app y el widget la rechazan. Solo va la clave **pública** |
| ¿A qué direcciones se conecta? | A tu proyecto de Supabase y a dos páginas públicas de Habbo.es, que reciben solo el nombre de cada keko: una dice si está conectado y la otra da el dibujo de su cabeza |

El script es público y se puede leer entero: [`scripts/widget/HabboInventario.js`](../scripts/widget/HabboInventario.js).

## Problemas comunes

| Qué pasa | Qué hacer |
|---|---|
| La cámara no ofrece abrir Scriptable, o Scriptable dice que no encuentra el script | Revisa que Scriptable esté instalada y que el script se llame exactamente `HabboInventario`. Si sigue igual, pasa los datos [a mano](#si-la-cámara-no-funciona-a-mano) |
| *«Este código no sirve»* | Al código le falta algo. Crea otro en Ajustes › Widget del iPhone |
| *«Falta conectar tu app»* | Repite el [paso 3](#paso-3-conectar-el-iphone) |
| *«Falta la función resumen_widget en Supabase»* | Haz el [paso 1](#paso-1-tu-supabase) |
| *«El token no es válido o se revocó»* | Agrega el iPhone de nuevo en Ajustes y escanea el código |
| *«La clave pública no es válida»* | Vuelve a escanear el código, o copia de nuevo la clave pública (nunca la secreta) |
| *«Sin conexión por ahora»* o *«Supabase no respondió»* | Se intenta solo en unos minutos. Si sigue, mira si Supabase pausó tu proyecto por inactividad |
| *«La app envió un formato distinto»* | Tu script es de otra versión: [actualízalo](#actualizar-el-widget) |
| *«Supabase no reconoció tu zona horaria»* | Revisa la zona horaria en los ajustes del iPhone |
| *«Usa el tamaño grande»* | Elegiste el tamaño pequeño. Quita el widget y agrega el grande |
| *«Perfiles ocultos»* | Es normal si tus kekos ocultan su perfil en Habbo: no se puede saber si están conectados |
| No salen los botones | Actualiza **Scriptable** en la App Store y revisa que el [script sea el nuevo](#actualizar-el-widget) |
| Falta el botón **Todo** | Falta la parte de Supabase: mira [Actualizar el widget](#actualizar-el-widget) |
| *«Datos de…»* en ámbar, al lado de la cifra | Muestra lo último que leyó. Se pone al día cuando el iPhone lo actualice |
| El widget no muestra nada tuyo | Falta elegir el script: mantén pulsado el widget, **Editar widget** › **Script** › `HabboInventario` |

---

Scriptable y su ícono son de su autor, Simon Støvring. Habbo Inventario no tiene relación con él ni con Sulake.
