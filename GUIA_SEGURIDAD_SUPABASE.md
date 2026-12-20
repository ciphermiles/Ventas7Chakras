# Preparación de Supabase para la versión 20

## Antes de publicar

Los scripts de la raíz que comienzan por `supabase-` corresponden al diseño anterior. Se mantienen como referencia histórica. Evita ejecutarlos después de instalar v20. El cliente anterior deja de guardar cuando se restringe el acceso directo a las tablas.

1. Sigue la [guía de instalación aislada](README.md#instalar-una-tienda-ficticia-en-un-entorno-independiente) para ensayar en un proyecto de pruebas. El archivo `00-tienda-ficticia.sql` es exclusivo para proyectos vacíos.
2. Comprueba en una copia compatible con los datos de v19 que hay una sola fila para `tienda-principal` en `pos_state`, que existen `pos_backups` y `pos_login_aliases` y que los usuarios activos coinciden con sus cuentas confirmadas de Auth. Verifica que la cuenta Master pueda entrar. Conserva la resolución de alias existente.
3. Ensaya el despliegue de la función `pos-v20` y el cambio de estructura y permisos de `01-pruebas.sql` en la copia. La función comprueba la sesión con Auth y las operaciones autorizadas en el servidor. Las claves privilegiadas se quedan en el entorno de Supabase. La función necesita el acceso de servidor para leer y confirmar cambios.
4. Comprueba que las notificaciones de la tabla `pos_v20_clock` lleguen a dos equipos. Revisa también reconexión, corte, gasto, devolución parcial, consulta de bitácora y restauración del respaldo en la copia.
5. No reutilices la clave fija de v19. Elige otra desde **Autorizaciones** tras el cambio y emite tokens nuevos.

## Coordinación del cambio

Antes de la integración real, verifica una copia restaurable de la base, los usuarios, los alias, la configuración y la web. Confirma los saldos y cierra las cajas y las pestañas antiguas. Coordina una pausa de ventas para instalar la función, aplicar el cambio de permisos ya ensayado y publicar los recursos web de la misma versión. Los archivos SQL del repositorio no se ejecutan al integrar el código en GitHub.

Comprueba el inicio de sesión con los distintos perfiles, la recepción de tokens y la revisión de los saldos antes de reabrir. La aplicación instalada puede necesitar cerrarse y volver a abrirse para actualizar su caché. El primer inicio crea una sesión nueva.

## Si se necesita volver a la versión anterior

Durante las pruebas, basta con dejar de usar el sitio aislado. Si ya se ha aplicado el cambio de permisos a una base, revertir únicamente los archivos web no restablece el acceso anterior. Detén las operaciones y conserva una copia del estado más reciente. Concilia cualquier movimiento posterior al respaldo y restaura de manera coordinada la aplicación y la configuración de base de datos previamente verificadas. Nunca reemplaces ventas recientes con una copia anterior sin conciliación.
