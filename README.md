# Ventas 7 Chakras · v21

## Tesorería y cierre de caja

- Master, Admin y Supervisor tienen acceso inicial sin token a Tesorería. Vendedor conserva el acceso personal. Master administra la casilla de acceso en Usuarios.
- En **Cuenta bancaria** selecciona los cobros que ya aparecen en el banco. Indica la fecha de abono. Para diferencias elige solo un cobro y captura el neto real. Confirma por grupos de la misma fecha y concilia con el estado de cuenta. Las transferencias entran directamente. Los importes pendientes quedan fuera del disponible.
- En **Cuadres** registra el efectivo libre contado, el saldo real del banco y el resguardo del dueño, después de registrar depósitos y gastos. Excluye los fondos de apertura al contar. El primer ajuste concilia el historial con el saldo de arranque. No vuelvas a registrar movimientos cubiertos por ese ajuste.
- En **Sucursal** reparte el excedente de cada corte. El efectivo permanece en sucursal hasta distribuirlo. El resguardo sigue perteneciendo al negocio. El retiro definitivo reduce el disponible. Las compras de inventario reducen saldo y no se duplican como gasto de venta.
- Para un pago desde la caja abierta utiliza **Gastos → Registrar gasto de caja**. Usa Tesorería para pagos desde dinero libre, banco o resguardo. Registra cada movimiento una sola vez. Los movimientos de Tesorería no cambian el importe del arqueo del turno.
- En **Comisiones** establece vigencias con IVA incluido. La más reciente que cubra la fecha del cobro prevalece, salvo en depósitos confirmados. Los reembolsos no presuponen que el banco devuelve comisiones. Verifica diferencias con el banco. Usa una reversión y un nuevo registro para corregir movimientos. La conciliación se conserva y las diferencias posteriores se documentan con un cuadre.
- **Reportes** agrupa por fecha de la nota y descuenta devoluciones, comisiones y gastos. Las devoluciones en efectivo sobre cajas cerradas afectan la caja abierta del responsable si existe. Los importes de los cierres previos se mantienen.
- Los movimientos son registros internos. La aplicación no accede a la banca ni ordena transferencias.

## Actualización desde v20

Guarda y valida una copia privada de todas las tablas antes de publicar. En una instalación v20 activa aplica solamente `supabase/03-tesoreria.sql`, publica la función `pos-v20` con sus tres archivos y después el cliente. Conserva la ruta de `supabase/functions/pos-v20/finance.js` en el sitio. No vuelvas a ejecutar las fases de instalación de una tienda nueva. La bitácora financiera es independiente e inmutable desde la aplicación. Una restauración de respaldo que contiene otro historial financiero requiere revisión administrativa.

Las pruebas de la interfaz usan una tienda ficticia. Genera la demostración y ejecuta también `node tests/tesoreria.cjs`. Los pasos siguientes describen la instalación desde cero en un entorno aislado.

La aplicación usa el servicio `pos-v20`. La preparación de la base se separa de la activación para que las cajas de una versión anterior puedan terminar sus operaciones antes de cambiar de sistema. Conserva un respaldo verificable y evita ejecutar los scripts de demostración en el proyecto en uso.

- [Manual de ventas, caja y autorizaciones](MANUAL_USO_CLIENTE.md)
- [Preparación de Supabase y cambio de versión](GUIA_SEGURIDAD_SUPABASE.md)

## Generar la demostración local

Desde la raíz del repositorio, con Node 24, ejecuta `node tests/demo.cjs`. Se genera `Prueba-7-Chakras.html` con el cliente, el código de operaciones y datos ficticios. El generador excluye la configuración de la tienda. Abre solo ese HTML para la simulación sin conexión.

## Probar en dos pestañas

1. Abre **Prueba-7-Chakras.html** dos veces en el mismo navegador y perfil. Usa dos pestañas nuevas y abre el mismo archivo en cada una. Evita duplicar una pestaña que ya tenga la sesión iniciada.
2. Elige **Administración** en la primera y **Andrea · Vendedora** en la segunda. La demostración de Andrea ya tiene caja abierta y una venta por $40.00. Bruno tiene otra por $60.00.
3. Desde Administración entra en **Menú → Autorizaciones**. Elige a Andrea y selecciona **Devolución**. Genera el token.
4. En **Mi día** de Andrea busca la nota A-001 y pulsa **Devolución**. Indica una unidad y solicita autorización. Pulsa **Usar** junto al token, luego **Autorizar**. La nota debe quedar en $20.00 y el movimiento debe aparecer en la bitácora del equipo.
5. Para probar el corte, genera otro token para Andrea con **Corte de caja**. En la otra pestaña abre **Mi caja → Cerrar caja / corte**. También se puede introducir una clave fija configurada previamente desde Administración.
6. Puedes abrir una pestaña de Bruno para comprobar que no ve la nota ni el token de Andrea. Para repetir desde el inicio, cierra todas las pestañas, abre una nueva sin sesión y elige **Reiniciar datos ficticios**.

La demostración guarda datos ficticios en el navegador y usa comunicación local entre pestañas. No sincroniza dispositivos distintos. El aislamiento de los archivos locales varía según el navegador. Se probó con Chrome en Windows. Evita introducir datos, correos o claves reales. Para descartar las pruebas basta con reiniciar los datos ficticios. Esta demostración nunca debe publicarse como sistema de ventas.

## Cambios y decisiones

| Área | Comportamiento |
| --- | --- |
| Sesión y comunicación | Al recargar, el cliente comprueba la sesión, lee la tienda y vuelve a suscribirse. Al recuperar foco o conexión vuelve a consultar. Una revisión numérica avisa de los cambios y hay una consulta de respaldo cada 5.5 segundos con la pestaña visible. Pulsar el indicador superior actualiza de inmediato. El intervalo no garantiza una latencia máxima. |
| Guardado | El servidor recibe operaciones y confirma una revisión a la vez. Ante contención, repite la operación sobre los datos actuales hasta cinco intentos. Una edición administrativa obsoleta se rechaza y debe volver a abrirse. El cobro conserva el carrito hasta recibir confirmación. |
| Panel de equipo | Master, administrador y supervisor pueden consultar el historial registrado por todos, filtrar por usuario, fecha y texto, y recorrer páginas de 12 filas. La bitácora recoge operaciones guardadas, no cada clic o consulta. Las ventas recientes y los avisos de existencias muestran información adicional. |
| Vendedor | El panel personal queda habilitado incluso si el antiguo acceso al dashboard figuraba desactivado. Ventas, caja, punto de venta y gastos se muestran según permisos. El servidor elimina del envío el historial ajeno, costos, ganancias, movimientos generales, respaldos y la clave fija. El catálogo y el stock necesarios para vender se muestran si hay permiso de punto de venta. |
| Día y caja | El día se calcula con la hora de Ciudad de México. Una caja que sigue abierta conserva los totales de todo su turno aunque cruce medianoche. El detalle del vendedor se limita a hoy. Para salir se conserva la regla del programa original de cerrar antes la caja abierta. |
| Autorizaciones | Master, administrador y supervisor con acceso pueden elegir destinatario y operación. Cada token dura tres minutos, sirve una sola vez y aparece solo al emisor y al destinatario. Otro para la misma persona y operación sustituye al anterior. El emisor puede revocarlo. La validación y el cambio se confirman juntos. |
| Clave fija | Empieza desactivada. Master o administrador puede definirla en Autorizaciones. Se reservan seis dígitos para tokens. Admite de cuatro a doce dígitos con esa excepción y se rechaza la clave inicial de la versión anterior. La persona que autoriza la introduce directamente. La bitácora identifica el uso de clave fija, pero no puede identificar a su titular. Para identificar al emisor usa un token. |
| Devoluciones | Se separan renglones y presentaciones. El reembolso se registra contra la forma de pago elegida y reduce el cobro neto. Si hay varios medios, elige uno con saldo suficiente o divide la devolución. Se conserva el importe del corte ya cerrado. La devolución de una venta de otra caja no descuenta efectivo automáticamente de la caja actual. Hay que acordar el tratamiento contable de ese caso antes de publicar. |
| Pantalla | Menú superpuesto con cierre por botón, toque exterior o Escape. Las opciones se desplazan dentro del panel y el cierre de sesión queda en el pie. Las tablas se apilan según su espacio disponible. El panel personal ofrece botones en la propia nota. Los campos usan un tamaño base de 16 px con la fuente estándar. |

## Instalar una tienda ficticia en un entorno independiente

**No ejecutes los SQL de este paquete en el proyecto en uso.** El cliente v19 escribe directamente en las tablas. La migración de prueba restringe esos accesos y requiere el servicio v20. Mezclar ambas versiones dejaría equipos antiguos sin posibilidad de guardar. El archivo `00` crea tablas desde cero y está diseñado para fallar si ya existen.

1. Crea un proyecto de pruebas vacío de Supabase y deshabilita el registro público de usuarios. Confirma que es un proyecto distinto al de la tienda. No copies datos privados, claves ni sesiones de producción.
2. En el editor SQL de ese proyecto ejecuta en orden `supabase/00-tienda-ficticia.sql`, `supabase/01-pruebas.sql` , `supabase/02-activar.sql` y `supabase/03-tesoreria.sql`. Verifica que `pos_v20_clock` se encuentre en la publicación `supabase_realtime`. Si la publicación no existe, la consulta periódica sirve de respaldo. Consulta la [guía de cambios de PostgreSQL de Supabase](https://supabase.com/docs/guides/realtime/postgres-changes).
3. En Authentication crea y confirma las cuentas de prueba `master@ventas7chakras.local`, `admin@ventas7chakras.local`, `supervisor1@ventas7chakras.local`, `vendedor@ventas7chakras.local` y `vendedor2@ventas7chakras.local`. Asigna contraseñas de prueba únicas. Los alias son la parte anterior a la arroba. Las cuentas de esta instalación parten sin ventas ni cajas abiertas.
4. Desde la raíz del repositorio, con la CLI de Supabase configurada para tu entorno, despliega **solo** la función en el proyecto de pruebas. Sustituye el identificador del ejemplo.

```sh
supabase functions deploy pos-v20 --project-ref ID_DEL_PROYECTO_DE_PRUEBAS
```

La función comprueba la identidad con el servicio de Auth en cada petición, exige un correo confirmado y determina permisos desde el registro del usuario. El archivo `supabase/config.toml` delega la verificación en esa función. Nunca publiques la función sin dicha comprobación. La variable privilegiada `SUPABASE_SERVICE_ROLE_KEY` se usa únicamente en el servidor. Consulta [autorización de funciones](https://supabase.com/docs/guides/functions/auth) y [variables del entorno de Supabase](https://supabase.com/docs/guides/functions/secrets).

5. En una carpeta fuera del repositorio, copia `index.html`, `treasury.js`, `supabase/functions/pos-v20/finance.js`, `styles.css`, `app.js`, `service-worker.js`, `manifest.webmanifest` y los cuatro PNG de la raíz. Copia también `cloud-config.example.js` con el nombre `cloud-config.js` en esa carpeta. **No copies ni edites el archivo de conexión de producción.** Define `enabled` como `true`, usa exclusivamente la URL y la clave **publicable** del proyecto de pruebas. No uses la clave de servicio en el navegador. Aloja únicamente esa carpeta en un dominio de pruebas con HTTPS. El cliente necesita conexión y descarga la biblioteca de Supabase desde el CDN, como en v19.
6. Entra como administrador, configura una clave de **prueba** si la necesitas y abre una caja como vendedor. Repite el recorrido de venta, gasto, devolución y corte en dos dispositivos. Prueba también recargar la sesión y regresar de modo avión. Si una acción queda sin confirmación, revisa actividad y folio antes de repetirla.

## Verificación local y límites

Se usaron datos ficticios y Node 24. Los comandos se ejecutan desde la raíz del repositorio. Para las pruebas opcionales instala PGlite 0.6.3 y Playwright en un directorio de pruebas. El navegador usa Chrome de Windows o la ruta indicada por la variable de entorno `CHROME`.

```powershell
node tests/demo.cjs
node tests/pruebas.mjs
$env:PGLITE = '@electric-sql/pglite'
node tests/pruebas.mjs
node tests/integracion.mjs
node tests/navegador.cjs ./Prueba-7-Chakras.html
```

- La prueba funcional se ejecutó tanto en memoria como con PostgreSQL local mediante PGlite. Incluyó dos ventas simultáneas, intento concurrente de consumir un token, vencimiento, destinatario, operación equivocada, permiso retirado, reembolso, clave fija, cambio de día y respaldo.
- La prueba de integración ejecutó los tres scripts y la entrada HTTP usando servicios de Auth y PostgREST simulados. Incluyó apertura, venta, token para un vendedor, corte y cambio de alias. La migración también se probó dos veces sobre una estructura equivalente a la de v19.
- En Chrome se probaron cuatro sesiones, recarga, llegada de una autorización durante la captura de un folio, registro de gasto, devolución, cierres por token y clave, filtros y alta de tipo de producto. Se revisaron 11 secciones y el formulario de producto en 11 combinaciones de tamaño y escala. Se midió el ancho general, los controles fuera de pantalla y la posición de los botones del menú. Se revisaron capturas de escritorio y celular simulado.
- Los tamaños probados van de 320 a 1440 px. Para aproximar zoom de escritorio de 125 %, 150 % y 200 % sobre 1280 × 720 se usaron áreas útiles de 1024 × 576, 853 × 480 y 640 × 360. También se amplió el texto al 125 % y 140 %. La prueba táctil utilizó perfiles de iPhone 13 y Pixel 7 en Chromium. Verificó giro, desplazamiento, apertura, cierre por toque exterior, tamaño de campos y cierre de sesión. Quedan pendientes Safari, iOS y Android físicos y el gesto de pellizco.

## Comprobaciones en cada publicación

La versión utiliza un documento JSON compartido dentro del servidor. El aviso de cambio es pequeño, pero procesar una transacción todavía requiere leer y guardar el documento. No se midieron la red real, el volumen de operaciones, los límites de las funciones ni la configuración real de Realtime. Mide cuánto tarda una autorización entre equipos con datos ficticios de volumen similar a la tienda. Si el documento crece demasiado, conviene separar ventas, movimientos y caja en tablas.

El respaldo manual y el automático se generan desde una cuenta con permiso de respaldos. Los respaldos nuevos excluyen PIN y tokens. La clave fija y las autorizaciones anteriores no se migran. Verifica un ciclo de respaldo y restauración en la prueba. Revisa reglas de devolución después del corte y la asignación real de usuarios antes de cambiar de versión.

**Para volver atrás en esta evaluación** basta con dejar de usar el dominio de pruebas. La tienda actual sigue intacta. Antes de una futura migración real se necesita una copia independiente de la base, cuentas, alias, permisos, archivos web y configuración. Verifica que se pueda restaurar en otro entorno y coordina el cambio con todas las cajas cerradas. Si ya hubiera ventas en una versión nueva, concilia esos movimientos antes de restaurar datos anteriores. Evita copiar un JSON antiguo encima de operaciones posteriores.
