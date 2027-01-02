# Habbo Inventario

Aplicación de escritorio (Windows y macOS) para llevar la compra y venta de furnis en **Habbo.es**: stock, costo promedio, precios de lista, ganancias esperadas y realizadas con la comisión exacta del mercadillo, alertas de pérdida y compras y ventas en tiempo real desde **SniperMercadillo** (extensión de G-Earth), aunque los snipers corran en servidores remotos.

> Proyecto de fans, sin relación con Sulake ni con Habbo. Habbo, los nombres y las imágenes de los furnis son de Sulake Oy.
> La app funciona **solo con el hotel Habbo.es**. No tiene soporte para Habbo Origins ni para otros hoteles.

## Contenido

- [Qué hace](#qué-hace)
- [Cómo funciona](#cómo-funciona)
- [Instalación y configuración](#instalación-y-configuración) (paso a paso)
- [Widget del iPhone](#widget-del-iphone-opcional) (opcional)
- [Problemas comunes](#problemas-comunes)
- [Seguridad](#seguridad)
- [Comisión del mercadillo](#comisión-del-mercadillo)
- [Importar desde Excel](#importar-desde-excel)
- [Datos en tu equipo](#datos-en-tu-equipo)
- [Licencia](#licencia)

## Qué hace

| Vista | Qué muestra |
|---|---|
| **Resumen** | Lo que ganas, de un vistazo. La **ganancia realizada** del período (7 d, 30 d, este mes o todo) y su curva: al recorrerla, la cifra dice cuánto llevabas hasta esa fecha y cuánto entró ese día o esa semana; un clic abre ese tramo en el Historial. Al lado, el **capital en juego** (en mano y publicado) y la **ganancia por vender**. Debajo, tus números **por keko** (un clic filtra todo) y los **destacados** (más por vender, más vendidos por unidades, mejores furnis por ganancia y el capital dormido, con 14 días o más en mano). Si algo necesita tu atención (pérdidas, ventas por asignar, compras por revisar, fantasmas, diferencias de la Auditoría u ofertas que caducan), sale arriba; si no, *Todo en orden* |
| **Mercadillo** | Solo lo que está publicado en el mercadillo de Habbo.es, en orden contable: unidades, costo, precio de lista, lo que **entraría** ya sin la comisión, la ganancia esperada y su **% ROI** (esa ganancia sobre lo que te costó). Cada fila cuadra: *Entraría total − Costo total = Ganancia esp.* Un clic en un furni abre lo que la fila no dice: la comisión, el precio mínimo para no perder y la ganancia realizada con las que ya vendiste en ese keko. En cada fila, **Vendido** y **Retirar** (de lo más antiguo a lo más nuevo, FIFO) y la **Caducidad**: cuánto le falta a la oferta del Sniper que vence antes (en ámbar si falta menos de un día). En un **keko manual** no hay caducidad y el precio lleva un lápiz: un clic abre **«Cambiar el precio de lista»** (eliges el precio y cuántas, en créditos o neto, con el antes → ahora de la comisión y la ganancia; si es una parte de un lote, el lote se divide). En un keko con Sniper el precio lo lleva el Sniper. La cabecera de cada keko muestra en una dona y una barra de colores lo que entraría por cada furni |
| **Inventario** | Cada lote en tres pestañas: **Comprado** (en mano, solo costo), **Publicado** y **Vendido**, en una línea que no se va al bajar (al pasar por una pestaña, sus totales). Cada fila dice lo que cuenta en esa pestaña: cuántos **días lleva en mano**; el precio de lista, lo que entraría, la ganancia esperada, el **% ROI** y cuánto falta para que **caduque** la oferta (en un keko manual, hace cuánto la publicaste, y el lápiz para cambiar el precio); o a cuánto se vendió, cuánto entró, cuándo y si fue del Sniper o manual. Los lotes del mismo furni se **agrupan en una fila** con sus totales y se despliegan al hacer clic, del más antiguo al más nuevo con la marca «1º en salir» (en Comprado, con una franja de lo que costó cada lote). Un clic en un lote abre lo que la fila no dice: la comisión, cuánto tardó en venderse, de dónde salió y el número de serie de los **LTD** (#45). En la fila del furni, «Publicar todo» y «Vender» (o «Vendido» y «Retirar»); en cada lote, «Publicar» solo ese lote. Los lingos salen al pasar el ratón. En la cabecera, «+ Compra» y «Venta» (tradeos sin comisión o ventas desde otro keko). Arriba, en una línea, las compras que llegaron del Sniper para confirmarlas y las ofertas caducadas; en **Por asignar**, las ventas del Sniper que no casaron con ningún lote, para asignarlas o descartarlas |
| **Historial** | Todas las ventas de la cuenta en orden cronológico, sin importar el keko. Arriba, los filtros en una línea que no se va al bajar: furni, fechas, keko, Sniper o manual y «Con pérdida», con cuántas hay (se recuerdan). Debajo, la **ganancia del período con sus barras por día**: al pasar por un día, el resumen entero (cuánto vendiste, costó, entró, comisión, ganancia, Sniper, manual y el mejor furni) habla de ese día; con un clic, el libro muestra solo ese día. El libro va agrupado por día, con el subtotal del día bajo cada columna (unidades, costo, lo que entró, ganancia y **% ROI**); un clic en una venta abre lo que la fila no dice (comisión, cuánto tardó en venderse, lote y quién la registró), con «Ver en el Inventario» y «Deshacer venta». Los lingos salen al pasar el ratón. Las ventas del Sniper por asignar van en azul, para asignarlas desde ahí. **Exportar CSV** de lo filtrado, para Excel, con las mismas columnas. Se pone al día solo cuando el Sniper vende |
| **Auditoría** | Compara el inventario de Habbo que envía cada sniper (uno por keko) con lo que la app tiene en mano y muestra **solo las diferencias**: sobrantes (entrada con costo, «son de este keko» o «volvieron de otro keko»), faltantes (las vendí, están en otro keko o borrar), LTD con otro número y furnis sin registrar (agregar o quitar de la auditoría). Si el Sniper sabe lo que costó un furni, la entrada propone ese costo. Si un sobrante puede ser algo que tenías publicado, lo dice y lo regresa a Comprado con **«Volvió del Mercadillo»**. Cuando el Sniper envía también lo que ese keko tiene **a la venta**, cada furni lleva sus dos cuentas (en la mano y a la venta) y la Auditoría encuentra además lo que está a la venta y en la app sigue en la mano, lo que tiene otro precio, lo que ya no está a la venta y lo que la app no tenía anotado, cada caso con su botón. Lo recién movido sale como **«se está aclarando»** y no cuenta |
| **Ajustes** | Los datos para configurar cada sniper y sus tokens (uno por VPS), tus **kekos** (los de los snipers y los manuales), el [widget del iPhone](#widget-del-iphone-opcional), importar desde Excel, catálogo de Habbo.es, versión y actualizaciones, tema y cuenta |

**Los mismos nombres en todas las tablas:** «c/u» es por unidad (en gris) y «total», la fila entera (más marcado). *Costo* es lo que pagaste; *Lista* y *Venta*, lo que paga el comprador; *Entraría* y *Entró*, lo que recibes ya sin la comisión. Si la ventana es angosta, algunas columnas pasan al detalle de cada fila: nunca hay que deslizar de lado.

**Kekos:** cada lote sabe en qué cuenta de Habbo está. El Inventario y el Mercadillo se dividen en una tarjeta por keko, con una cabecera que resume lo que hay (lotes, unidades y dinero) y, en una dona, dónde está tu dinero furni por furni. Los kekos de tus snipers se detectan solos; los **manuales** (una bodega, un keko de tradeos sin Sniper) se registran en Ajustes, nunca se auditan y no ensucian las auditorías de los snipers. «+ Compra» y «Venta» piden el keko, y lo que tenías en mano sin keko se ordena por furni desde Ajustes → Kekos.

Lo que tienes en mano no tiene precio ni ganancia: el precio aparece al publicar o al vender. Vender una parte de un lote lo divide y congela el precio real de venta.

**Monedas:** el dinero va en créditos (**c**) y en lingos (**L**), siempre con esas abreviaturas y sin íconos, en toda la app. La tasa es la de Habbo.es, 1 L = 50 c. En el Resumen eliges cuál ver arriba a la derecha; la otra sale al pasar el ratón.

**Temas:** *Grafito* (oscuro) y *Plomo* (claro). Se cambian arriba a la derecha o en Ajustes.

**Novedades:** arriba a la derecha está la versión que usas. Un clic abre lo que trajo esa versión y todas las anteriores; al actualizar, la misma ventana sale sola una vez.

**Ofertas que caducan:** una oferta del Mercadillo de Habbo.es dura 7 días (168 h). Si caduca, el furni vuelve a tu inventario de Habbo, y la app lo regresa sola a Comprado cuando el inventario que envía el Sniper lo trae en la mano (solo en ese keko, y te avisa). Lo del Sniper ya caducado también se puede retirar desde la app. La pestaña **«Expirado»** del Mercadillo de Habbo es solo un aviso: no hace falta tocarla.

## Cómo funciona

```
 VPS 1 ─ G-Earth + SniperMercadillo ─┐
 VPS 2 ─ G-Earth + SniperMercadillo ─┼──►  Supabase (tu proyecto)  ◄──►  Habbo Inventario (tu PC)
 VPS n ─ G-Earth + SniperMercadillo ─┘     Postgres + tiempo real          app de escritorio
```

- Los datos viven en **tu propio proyecto de Supabase** (Postgres). Cada persona que usa la app tiene el suyo: nadie ve los datos de otro.
- Los snipers escriben directo en Supabase con un token propio; tu PC no expone ningún puerto ni tu IP.
- La app se entera al instante de cada compra (Supabase Realtime) y la muestra para revisarla.
- El Sniper es opcional: sin él, todo se registra a mano.

## Instalación y configuración

Tiempo aproximado: **10 minutos**. Solo necesitas una cuenta gratuita de Supabase.

> **Atajo:** la app trae un **asistente** que recorre estos mismos pasos al abrirla por primera vez (opción *«Configurar desde cero»*): abre cada página de tu proyecto en Supabase, copia cada migración con un clic y detecta sola cuáles ya instalaste, sin pedirte nunca la clave secreta. Puedes instalar la app ([paso 5](#paso-5--conectar-la-app)) y dejar que te guíe, o seguir esta guía.

| Paso | Qué haces | Dónde |
|---|---|---|
| [1](#paso-1--crear-el-proyecto-en-supabase) | Crear el proyecto | supabase.com |
| [2](#paso-2--ejecutar-las-migraciones-en-orden) | Instalar la base de datos (25 archivos `.sql`, en orden) | SQL Editor de Supabase |
| [3](#paso-3--crear-tu-usuario-y-cerrar-el-registro) | Crear tu usuario y cerrar el registro | Authentication de Supabase |
| [4](#paso-4--copiar-la-url-y-la-clave-pública) | Copiar la URL y la clave pública | Project Settings de Supabase |
| [5](#paso-5--conectar-la-app) | Conectar la app: con el instalador **o** desde el código con `.env` | Tu PC |
| [6](#paso-6--conectar-snipermercadillo-opcional) | Conectar tus snipers (opcional) | Ajustes de la app |

### Paso 1 · Crear el proyecto en Supabase

1. Entra a [supabase.com](https://supabase.com) y crea una cuenta (el plan **Free** alcanza).
2. Pulsa **New project** y completa:

   | Campo | Qué poner |
   |---|---|
   | Name | El que quieras, por ejemplo `habbo-inventario` |
   | Database Password | Una contraseña fuerte. Guárdala en un lugar seguro: la app **no** la necesita |
   | Region | La más cercana a ti y a tus VPS |

3. Espera 1 o 2 minutos a que el proyecto termine de crearse.

> En el plan gratis, Supabase pausa los proyectos que pasan una semana sin actividad. Si te pasa, reactívalo desde el panel: tus datos siguen ahí.

### Paso 2 · Ejecutar las migraciones (en orden)

Las migraciones son los archivos de [`supabase/migrations/`](supabase/migrations/): crean las tablas, las vistas, la seguridad y las funciones de la app. Se ejecutan **una sola vez cada una y en este orden**:

| # | Archivo | Qué agrega |
|---:|---|---|
| 1 | `20260927000000_esquema_inicial.sql` | Tablas, vistas, seguridad por filas y tokens del sniper |
| 2 | `20260928000000_eventos_sniper.sql` | Eventos del Sniper: compra, publicar y recuperar |
| 3 | `20260929000000_precio_lista_y_comision.sql` | Comisión del mercadillo y precio de lista |
| 4 | `20260930000000_venta_neta_mercadillo.sql` | Las ventas en el mercadillo guardan lo que entró (neto) |
| 5 | `20261001000000_publicacion_manual.sql` | Publicar y retirar a mano |
| 6 | `20261002000000_publicar_furni.sql` | Publicar un furni completo |
| 7 | `20261003000000_vender_retirar_furni.sql` | Vendido y Retirar desde el Mercadillo |
| 8 | `20261004000000_venta_en_mano.sql` | Ventas manuales (tradeos y otros kekos) |
| 9 | `20261005000000_sin_precio_de_referencia.sql` | Lo que está en mano solo tiene costo |
| 10 | `20261006000000_numero_ltd.sql` | Número de serie de los LTD |
| 11 | `20261007000000_auditoria_inventario.sql` | Auditoría del inventario de Habbo (por keko) |
| 12 | `20261008000000_kekos_manuales.sql` | Kekos manuales (bodegas y kekos sin Sniper) |
| 13 | `20261009000000_costos_auditoria.sql` | Costos del Sniper en la auditoría |
| 14 | `20261010000000_costos_por_tramo.sql` | Costos por tramo en la auditoría (un costo por lote) |
| 15 | `20261011000000_inventario_en_vivo.sql` | El inventario del Sniper llega al instante (avisos de la auditoría) |
| 16 | `20261012000000_limpieza_tokens.sql` | Eliminar tokens con limpieza profunda de su keko |
| 17 | `20261013000000_origen_con_evidencia.sql` | Auditoría: «Vinieron de otro keko» solo con evidencia |
| 18 | `20261014000000_inventario_por_keko.sql` | Inventario y Mercadillo por keko: cada acción en su keko y las partes de un lote conservan su keko |
| 19 | `20261015000000_ventas_sniper.sql` | Ventas del Sniper: cada venta del mercadillo pasa a Vendido en su keko; lo que no casa queda por asignar |
| 20 | `20261016000000_hora_ventas_manuales.sql` | Las ventas que registras a mano guardan su hora (si son de hoy) y quedan marcadas como manuales |
| 21 | `20261017000000_regreso_mercadillo.sql` | Los furnis cuya oferta caducó (7 días) vuelven solos a Comprado cuando el Sniper los ve en el inventario; lo demás, con «Volvió del Mercadillo» en la Auditoría |
| 22 | `20261018000000_precio_kekos_manuales.sql` | En un keko manual, cambiar el precio de lo publicado (de todo o de una parte, que se divide); en un keko con Sniper el precio lo sigue llevando el Sniper |
| 23 | `20261019000000_publicar_lo_caducado.sql` | El Sniper puede volver a publicar lo que acaba de caducar aunque su inventario aún no haya llegado (reutiliza ese lote); nunca toma unidades de otro keko al publicar |
| 24 | `20261020000000_foto_mercadillo.sql` | Recibe la foto de lo que cada keko tiene a la venta en Habbo y la compara con lo publicado en la app. No cambia ningún lote |
| 25 | `20261021000000_auditoria_con_mercadillo.sql` | La Auditoría muestra las diferencias con lo que hay a la venta y las resuelves con un clic. Nada se corrige solo |

La 26, `20261022000000_resumen_widget.sql`, y la 27, `20261023000000_periodos_widget.sql`, son **opcionales**: solo hacen falta para el [widget del iPhone](#widget-del-iphone-opcional). Sin ellas la app funciona completa y nunca te las pide.

Para cada archivo, en orden:

1. En Supabase, abre **SQL Editor** (menú de la izquierda) y pulsa **New query** (o el **+**).
2. Abre el archivo (en tu copia del proyecto o en GitHub con el botón *Raw*), copia **todo** su contenido y pégalo en el editor.
3. Pulsa **Run** (o `Ctrl + Enter`). Debe responder *Success. No rows returned*.
4. Si Supabase avisa *Potential issue detected* (algunas migraciones reemplazan funciones de la anterior), confirma con **Run this query**.

Cada archivo comprueba que el anterior se haya ejecutado. Si te saltas uno, verás un error como *«Falta ejecutar antes 20261002000000_publicar_furni.sql»*: ejecuta el que falta y sigue desde ahí.

> **Al actualizar la app:** si el [`CHANGELOG.md`](CHANGELOG.md) de una versión nueva indica una migración, ejecútala igual que estas, sin volver a correr las anteriores.

### Paso 3 · Crear tu usuario y cerrar el registro

La app no tiene registro abierto: el único usuario de tu proyecto lo creas tú.

1. **Authentication → Users → Add user → Create new user**: escribe tu email y una contraseña, marca **Auto Confirm User** y pulsa **Create user**.
2. **Authentication → Sign In / Providers**: desactiva **Allow new users to sign up** y guarda. Así nadie más puede crearse una cuenta en tu proyecto.

Ese email y esa contraseña son los que usarás para entrar a la app.

### Paso 4 · Copiar la URL y la clave pública

| Dato | Dónde está | Cómo se ve |
|---|---|---|
| **Project URL** | Project Settings → **Data API** (o el botón **Connect** de arriba) | `https://abcd1234.supabase.co` |
| **Clave pública** | Project Settings → **API Keys**: la *Publishable key*, o en *Legacy API Keys* la **anon public** | `sb_publishable_…` o `eyJ…` |

> **Nunca uses la clave secreta** (*Secret key* o `service_role`): salta todas las protecciones de la base de datos. La app la detecta y la rechaza.

### Paso 5 · Conectar la app

Elige **una** de las dos opciones.

#### Opción A · Con el instalador (recomendada)

1. Descarga el instalador de la última versión en [**Releases**](https://github.com/xJp-P/Habbo-inventario/releases/latest):

   | Sistema | Archivo |
   |---|---|
   | Windows 10/11 | `Habbo-Inventario-Windows-x.y.z.exe` |
   | Mac con Apple Silicon (M1 o posterior) | `Habbo-Inventario-Mac-x.y.z-arm64.dmg` |
   | Mac con Intel | `Habbo-Inventario-Mac-x.y.z-x64.dmg` |

2. Instálala:
   - **Windows:** si aparece *«Windows protegió tu PC»*, pulsa **Más información → Ejecutar de todas formas** (la app no está firmada con un certificado de pago).
   - **macOS:** arrastra la app a **Aplicaciones**. La app no está notarizada por Apple: si al abrirla dice que *«está dañada»* o que no se puede verificar, abre la Terminal y ejecuta una vez:

     ```bash
     xattr -cr "/Applications/Habbo Inventario.app"
     ```

3. Ábrela. La primera vez te pregunta cómo quieres empezar:
   - **Ya tengo mi Supabase listo:** pega la **Project URL** y la **clave pública** del paso 4 y pulsa **Conectar**. Si a tu base le falta alguna migración, la app te muestra cuál y te deja copiarla.
   - **Configurar desde cero:** el asistente te guía por los pasos 1 a 4 sin salir de la app.
4. Entra con el email y la contraseña del paso 3.

No hace falta editar ningún archivo: la app guarda la conexión en su carpeta de datos y tu sesión cifrada con la llave de tu sistema operativo. Desde ahí se **actualiza sola**: al abrirse busca una versión nueva en GitHub y la instala.

#### Opción B · Desde el código fuente (con `.env`)

Requisitos: [Node.js](https://nodejs.org) **22.12 o superior** y [Git](https://git-scm.com).

1. Descarga el proyecto e instala sus dependencias:

   ```bash
   git clone https://github.com/xJp-P/Habbo-inventario.git
   cd Habbo-inventario
   npm install
   ```

2. Crea tu `.env` a partir de la plantilla [`.env.example`](.env.example):

   | Sistema | Comando |
   |---|---|
   | Windows (CMD o PowerShell) | `copy .env.example .env` |
   | macOS / Linux | `cp .env.example .env` |

3. Abre `.env` con cualquier editor de texto y reemplaza los valores de ejemplo:

   | Variable | ¿Obligatoria? | Qué poner |
   |---|---|---|
   | `SUPABASE_URL` | Sí | La **Project URL** del paso 4 |
   | `SUPABASE_ANON_KEY` | Sí | La **clave pública** del paso 4 (`sb_publishable_…` o `eyJ…`) |
   | `SUPABASE_EMAIL` | No | Tu email del paso 3. Solo para `npm run migrar` y `npm run supabase:probar` si aún no entraste a la app |
   | `SUPABASE_PASSWORD` | No | Tu contraseña del paso 3, en el mismo caso |

   Deja las variables opcionales comentadas (con `#` delante) si no las necesitas. El `.env` está en `.gitignore`: **nunca lo subas a GitHub**.

4. Comprueba la conexión (opcional, no escribe nada en tu base):

   ```bash
   npm run supabase:probar
   ```

   Revisa que el proyecto responda, que las migraciones estén instaladas y que la clave pública no pueda leer tus datos.

5. Abre la app y entra con tu usuario del paso 3:

   ```bash
   npm start
   ```

Si no creas el `.env`, la app abre el mismo asistente que en la opción A y guarda la conexión en `data/.env`. Si ambos existen, se usan primero las variables de entorno del sistema, luego el `.env` de la raíz y por último `data/.env`.

### Paso 6 · Conectar SniperMercadillo (opcional)

1. En la app: **Ajustes → Conexión con SniperMercadillo → Crear token**, uno por cada VPS. Cópialo: se muestra una sola vez.
2. En la configuración del sniper de ese VPS: la Project URL, la clave pública y ese token.

El bot envía cuatro tipos de evento a una sola función de Supabase (`registrar_eventos_sniper`):

| Evento | Qué pasa en el Inventario |
|---|---|
| **compra** | Entra como lote **«Por revisar»**: cuenta en tu stock y, al confirmarlo, pasa a en mano |
| **publicar** | Las unidades pasan a **Publicado** con su precio de lista (FIFO; si es una parte del lote, el lote se divide) |
| **recuperar** | Las unidades publicadas vuelven a **Comprado** (FIFO, en su keko o lo sin keko) |
| **venta** | Una unidad publicada pasa a **Vendido** en el keko de la venta, con el neto y la comisión exactos. Si no casa con ningún lote (furni sin registrar, nada publicado en ese keko, LTD con otro número o publicado después de la venta), queda en **Por asignar** |

Los reintentos del bot con el mismo `id_externo` se ignoran. Si el Sniper registra las ventas de un keko, la app pregunta antes de que marques una a mano en ese keko, para que no se cuente dos veces.

Además de los eventos, el Sniper envía dos fotos de su keko para la Auditoría: el **inventario** (`auditar_inventario`) y, si su versión lo hace, lo que tiene **a la venta** (`auditar_mercadillo`). El contrato completo (campos, respuesta y errores) está en [`docs/INTEGRACION-SNIPER.md`](docs/INTEGRACION-SNIPER.md).

## Widget del iPhone (opcional)

<img src="public/img/widget-ejemplo.webp" align="right" width="230" alt="El widget del iPhone, con datos inventados">

Tu ganancia, lo que tienes a la venta y tus kekos, en la pantalla de inicio del iPhone. Con botones para ver Hoy, 7 días, 30 días y Todo. Usa la app gratuita [Scriptable](https://apps.apple.com/es/app/scriptable/id1405459188) y solo lee: desde el widget nadie puede cambiar nada.

1. En la app, abre **Ajustes → Widget del iPhone** y pulsa **Configurar el widget**.
2. El asistente te lleva por cuatro pasos: preparar tu Supabase (las migraciones 26 y 27), poner el script en Scriptable, conectar el iPhone con un código QR y agregar el widget.
3. El script debe llamarse exactamente `HabboInventario`: con otro nombre, el código QR no lo encuentra.
4. ¿Ya lo tenías? La misma tarjeta avisa cuando hay una versión nueva, y tu conexión se conserva.

**Guía completa, con imágenes:** [docs/WIDGET-IPHONE.md](docs/WIDGET-IPHONE.md).

<br clear="right">

## Problemas comunes

| Mensaje o síntoma | Causa | Solución |
|---|---|---|
| *«Falta ejecutar antes …sql»* en el SQL Editor | Te saltaste una migración | Ejecuta la que indica y continúa en orden |
| *«Esa es la clave secreta (Secret key o service_role)»* | Pegaste la clave secreta | Usa la *Publishable key* o la **anon public** |
| *«La clave pública no parece válida»* | Clave incompleta o de otro lugar | Cópiala de nuevo desde Project Settings → API Keys |
| *«Invalid login credentials»* | Email o contraseña incorrectos, o usuario sin confirmar | Revisa el usuario en Authentication → Users (debe estar confirmado) |
| La app no carga tus datos y el proyecto no responde | Supabase pausó el proyecto por inactividad | Reactívalo desde el panel de Supabase |
| El Sniper dice *«HTTP 404»*, o sus compras no aparecen en la app | El Sniper apunta a **otro** proyecto de Supabase, o a ese proyecto le falta una migración | La URL de ⚙️ Ajustes del Sniper debe ser la misma que la de la app (**Ajustes → Cuenta y apariencia → Supabase**) y su token, uno creado en esta app. Si la app muestra el aviso ámbar, instala lo que falta |
| *«Para retirar lo que publicó el Sniper y ya caducó instala la migración…»* | A tu proyecto le falta la migración 21 | Ejecuta `supabase/migrations/20261017000000_regreso_mercadillo.sql` en el SQL Editor (el aviso ámbar de la app te la ofrece) |
| *«Para cambiar el precio de lo publicado instala la migración…»* | A tu proyecto le falta la migración 22 | Ejecuta `supabase/migrations/20261018000000_precio_kekos_manuales.sql` en el SQL Editor (el aviso ámbar de la app te la ofrece) |
| El Sniper dice *«No hay stock disponible del sprite … para publicar»* | Antes de la migración 23: el Sniper volvió a publicar algo cuya oferta acababa de caducar antes de que llegara su inventario. Desde la 23: ese keko no tiene en la app nada en la mano ni caducado de ese furni (quizá está en otro keko: el motivo lo dice) | Ejecuta `supabase/migrations/20261019000000_publicar_lo_caducado.sql` en el SQL Editor. Si ya la tienes, revisa la Auditoría de ese keko y del que nombra el motivo |
| *«Para resolver lo del Mercadillo instala la migración…»* | A tu proyecto le falta la migración 25 | Ejecuta `supabase/migrations/20261021000000_auditoria_con_mercadillo.sql` en el SQL Editor (el aviso ámbar de la app te la ofrece) |
| En la Auditoría, **«En el Mercadillo · todavía no llega»** | El Sniper de ese keko aún no envía lo que tiene a la venta (o falta la migración 25: el aviso ámbar lo dice) | Actualiza el Sniper a una versión que lo envíe y déjalo conectado. Mientras tanto, la Auditoría compara solo lo que hay en la mano |
| En el Mercadillo, furnis con unidades **«caducadas»** que ya no existen (repetidas) | Antes de la 1.10.0, lo que volvía del Mercadillo salía como sobrante en la Auditoría; si lo registraste con «Entrada con costo», el lote viejo se quedó publicado | La app te avisa arriba del Mercadillo y de Publicado («Ver cómo limpiarlos»). Deja el Sniper de cada keko conectado unos 3 minutos y, en el SQL Editor, ejecuta `scripts/limpiar-fantasmas/1-revisar.sql` (solo muestra qué borraría y por qué) y después `2-limpiar.sql` (borra solo esos lotes, sin registrar venta ni pérdida, y guarda una copia). `3-deshacer.sql` los devuelve |
| *«Windows protegió tu PC»* | La app no tiene certificado de pago | **Más información → Ejecutar de todas formas** |
| macOS dice que la app *«está dañada»* | La app no está notarizada | `xattr -cr "/Applications/Habbo Inventario.app"` |

## Seguridad

| Capa | Qué protege |
|---|---|
| Seguridad por filas (RLS) | Cada fila tiene dueño; solo tu usuario ve y cambia lo suyo |
| Clave pública sin permisos | Con la clave pública sola no se lee ni una tabla; solo se puede llamar a las funciones del sniper y del widget, que exigen un token |
| Tokens de sniper | Uno por VPS y revocables uno por uno. En la base solo queda su huella SHA-256 |
| Tokens del widget | Uno por iPhone, aparte de los de los snipers: solo leen el resumen. El código QR que lleva el token no se guarda en ningún sitio |
| Solo Habbo.es | La función del sniper rechaza cualquier otro hotel |
| Sesión cifrada | Se guarda cifrada con la llave del sistema operativo (DPAPI en Windows, Llavero en macOS) |
| Servidor local de la app | Escucha solo en `127.0.0.1` y bloquea peticiones de páginas web |

## Comisión del mercadillo

La ganancia esperada existe solo para lo **publicado** y descuenta la comisión que cobra el mercadillo de Habbo.es al vender a un precio *p* en créditos:

```
comisión = ⌈(p² + 16000·p) / 800000⌉      (2 → 1 · 150 → 4 · 2.500 → 58 · 99.999 → 14.500)
```

- Se calcula con aritmética entera, igual en la interfaz (`public/js/core/comision.js`) y en la base (`comision_mercadillo`); `npm run verificar` comprueba que coinciden de 0 a 200.000 créditos.
- Al publicar puedes escribir el precio de lista o, marcando **«Ingresar precio neto»**, lo que quieres recibir: la app calcula el precio de lista mínimo que lo deja.
- Al registrar una venta de lo publicado se guarda lo que **entró a tu monedero** (precio menos comisión) y la comisión aparte. Así la ganancia realizada sale de los créditos reales.
- Los precios en lingos (intercambios directos) no pagan comisión.

## Importar desde Excel

Si llevabas tu inventario en una planilla con las hojas *Inventario*, *Mercadillo* y *Resumen*: **Ajustes → Importar desde Excel**. Los nombres se corrigen al oficial de Habbo.es y todo entra en una sola transacción (o entra todo, o nada).

Ojo: la hoja *Inventario* del Excel corresponde a la vista **Mercadillo** de la app, y la hoja *Mercadillo* a la vista **Inventario**.

Desde el código fuente también se puede, con una comparación de totales contra el Excel:

```bash
npm run migrar -- "ruta/al/archivo.xlsx"
```

| Opción | Efecto |
|---|---|
| `--reemplazar` | Borra tus furnis y lotes antes de importar |
| `--mantener-nombres` | No corrige los nombres al oficial de Habbo.es |
| `--demo` | Importa a la base local del modo demo |

## Datos en tu equipo

La base de datos está en Supabase; en tu PC solo queda la carpeta de datos de la app:

| Sistema | App instalada | Desde el código (`npm start`) |
|---|---|---|
| Windows | `%APPDATA%\Habbo Inventario\` | `data/` del proyecto |
| macOS | `~/Library/Application Support/Habbo Inventario/` | `data/` del proyecto |

| Archivo | Contenido |
|---|---|
| `.env` | URL y clave pública de Supabase (si las configuraste desde la app) |
| `sesion-supabase.json` | Tu sesión, cifrada con la llave del sistema operativo |
| `furnidata-es.json`, `iconos/` | Catálogo e iconos de Habbo.es (se pueden borrar; se vuelven a bajar) |

## Licencia

MIT. Ver [LICENSE](LICENSE).

La app incluye la tipografía [Inter](https://github.com/rsms/inter), de The Inter Project Authors, con su propia licencia, SIL Open Font License 1.1: [Inter-LICENSE.txt](public/fuentes/Inter-LICENSE.txt).
