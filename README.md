# Legacy Launcher

Launcher de escritorio en español para un servidor de SA-MP. Interfaz propia de Legacy, perfil local, selección de la instalación de GTA, consulta real del servidor y conexión mediante el cliente SA-MP instalado.

La versión 0.1.2 aplica la temática **negro y morado neón a todo el launcher**: Inicio, Ajustes, Comunidad, fondos, tarjetas, botones, campos y mensajes. Incorpora el monograma **LG** y una ciudad nocturna en violeta. El [logo en PNG](assets/logo-lg.png) se puede usar también para el servidor; los iconos de Windows y del launcher usan el mismo diseño.

![Vista previa de Legacy Launcher](docs/legacy-launcher.png)

Ver también: [Ajustes](docs/legacy-settings.png) · [Comunidad](docs/legacy-community.png).

La versión 0.1.3 añadió la instalación automática de CEF 1.4.1. La versión 0.1.4 incorpora la actualización del propio launcher mediante GitHub Releases.

La versión 0.1.8 incorpora una pantalla de arranque propia, una interfaz de juego inmersiva con navegación superior, estado real del servidor y controles inferiores compactos.

La versión 0.1.9 abre en una ventana nativa de Windows, centrada y ajustada al escritorio, con controles normales de minimizar, maximizar y cerrar.

## Usarlo en Windows

Si descargas el instalador, ejecuta `Legacy-Launcher-0.1.11-Setup.exe` y sigue los pasos. Para usar la versión ZIP:

1. Extrae **todo** el ZIP de Windows en una carpeta. No ejecutes el programa desde dentro del ZIP.
2. Abre `Legacy Launcher.exe`.
3. En **Ajustes**, selecciona la carpeta que contiene `gta_sa.exe` y `samp.exe`.
4. Introduce la IP o el dominio del servidor y su puerto (por defecto, `7777`). Puedes añadir una invitación de Discord.
5. Guarda los ajustes, vuelve a **Inicio**, escribe tu nombre y pulsa **Jugar a Legacy**.

Requiere Windows 10/11 de 64 bits, una copia propia compatible de GTA San Andreas y el cliente SA-MP correspondiente al servidor. GTA y SA-MP no se incluyen ni se descargan desde este launcher. No necesitas Node.js para usar el paquete de Windows.

**La dirección de Legacy todavía no se ha proporcionado.** Por eso el launcher empieza con el servidor sin configurar y sin estadísticas ficticias. Puedes introducir la IP desde Ajustes, sin recompilar.

El paquete no tiene firma de editor de Windows. La conexión real al juego debe comprobarse en un PC con Windows y con la dirección de Legacy configurada; las pruebas automatizadas se realizan con un servidor SA-MP de prueba local y un proceso simulado.

## Funciones

- Guarda el nombre del jugador y las preferencias en el perfil del usuario.
- Comprueba que la carpeta elegida contiene los dos ejecutables requeridos.
- Consulta el protocolo UDP de SA-MP para mostrar jugadores, capacidad y tiempo de respuesta.
- Abre `samp.exe` con la dirección del servidor y guarda el nombre en la configuración de SA-MP de Windows.
- Abre exclusivamente invitaciones HTTPS de Discord validadas.
- Muestra la actividad del launcher en Discord durante una sesión de **Legacy Roleplay**, con los jugadores conectados y la capacidad del servidor.
- Diferencia entre servidor sin configurar, sin respuesta y en línea. Si el servidor tiene las consultas UDP desactivadas, puede aparecer sin respuesta aunque permita entrar a jugar.

## Desarrollo

Requiere Node.js 22.12 o posterior y npm. Desde esta carpeta:

```sh
npm ci
npm test
npm start
```

La interfaz y las consultas también pueden comprobarse en Linux o macOS; la función de jugar exige Windows. Abrir `renderer/index.html` en un navegador permite ver el diseño, pero no acceder al juego ni a los ajustes del equipo.

Las preferencias se guardan en `%APPDATA%\Legacy Launcher\settings.json` en Windows. Si el archivo está dañado, la aplicación muestra un aviso y permite guardar una configuración nueva.

## Datos para distribuir a los jugadores

Antes de compilar, edita `launcher-config.json`:

```json
{
  "name": "Legacy",
  "serverHost": "",
  "serverPort": 7777,
  "discordUrl": "",
  "discordApplicationId": "1505357433722376313"
}
```

Sustituye `serverHost` por la IP o el dominio **sin** `samp://`, `http://` ni puerto. Introduce el puerto en `serverPort`. Puedes dejar `discordUrl` vacío hasta disponer de una invitación oficial. Los datos iniciales se aplican a nuevas instalaciones; los usuarios que ya tengan preferencias conservarán sus datos guardados.

### Actividad de Discord

El campo `discordApplicationId` identifica la aplicación registrada en el [Portal de Desarrolladores de Discord](https://discord.com/developers/applications). Discord usa el nombre de esa aplicación para el encabezado de la actividad. Puedes cambiarlo en **General Information**. Si cambias de aplicación, copia su **Application ID** como texto a `launcher-config.json` antes de compilar. Si el campo está vacío, la integración queda desactivada.

La actividad aparece al entrar con **Jugar a Legacy** y se retira al salir del servidor o cerrar GTA. Requiere Discord de escritorio abierto, la opción de compartir actividad activada en Discord y el registro local de SA-MP habilitado. El launcher puede seguir ejecutándose en segundo plano si cierras su ventana durante la partida.

El recuento se actualiza cada 30 segundos mediante la consulta UDP de SA-MP y se oculta si el servidor deja de responder a esa consulta. La actividad se limita a la dirección incluida en `launcher-config.json` o, si ese campo está vacío, al servidor configurado en Ajustes al pulsar **Jugar a Legacy**.

## Compilar para Windows

```sh
npm run dist:win
```

El resultado aparece en `release/Legacy-Launcher-0.1.11-Windows-x64.zip`. Incluye el ejecutable y los archivos de Electron; hay que distribuir el ZIP completo. Para generar un instalador desde Windows:

```sh
npm run dist:installer
```

El flujo `.github/workflows/build-windows.yml` compila el ZIP y el instalador en Windows y los conserva como artefactos descargables. Puedes ejecutarlo desde **Actions → Compilar Legacy Launcher para Windows → Run workflow**; también se ejecuta en pull requests y al integrar cambios en `main`. Solo las compilaciones exitosas de `main` publican una nueva versión estable en GitHub Releases.

## Actualizaciones del launcher

Instala una vez la versión 0.1.4 o posterior con el archivo Setup.exe de [Releases](https://github.com/BladimirFC/legacy-launcher/releases/latest). Al abrir el launcher se comprueba la última versión estable; desde 0.1.7, si existe una nueva, se descarga automáticamente (con progreso y descarga diferencial cuando esté disponible). Tras confirmar Actualizar y reiniciar, se aplica en modo silencioso sin volver a mostrar el asistente de instalación y el launcher se abre de nuevo. La primera actualización desde 0.1.6 aún puede mostrar el asistente porque esa versión utiliza el actualizador anterior. Las preferencias de AppData se conservan. Desde 0.1.5 la comprobación se hace en el proceso principal al iniciar y antes de abrir SA-MP. En 0.1.6 se reutiliza una comprobación correcta de hace menos de 60 segundos para evitar consultas repetidas; si ha caducado, se vuelve a consultar antes de jugar. No se muestra un panel si la versión está vigente. Si hay una actualización o no se puede verificar la versión, el launcher bloquea Jugar hasta resolverlo. La versión ZIP comprueba la versión, pero si necesita actualizarse muestra un enlace al instalador; no aplica actualizaciones en su propia carpeta. El bloqueo es local al launcher, no una restricción del servidor SA-MP.

La fuente de actualizaciones es el repositorio público oficial en HTTPS; electron-updater verifica el SHA-512 del instalador. Por ahora los ejecutables no tienen firma Authenticode y se requiere confirmación explícita antes de aplicar la actualización; no existe una firma independiente del manifiesto ni garantía de rollback del instalador. Protege la cuenta de GitHub, las ramas y las publicaciones. No distribuyas tokens en la aplicación.

Para publicar una nueva versión, aumenta la versión en package.json y package-lock.json en el mismo commit, pasa las pruebas e integra en main. GitHub Actions crea primero una Release borrador con el instalador, su blockmap, ZIP y latest.yml, verifica el paquete durante el build y publica la Release completa. Una versión existente no se sobrescribe; si queda un borrador incompleto, revísalo antes de reintentar.

## Recursos del juego para SA-MP 0.3.7

El launcher mantiene un paquete de modelos DFF y texturas TXD en `modloader/legacy-resources/`. Instala previamente [Mod Loader y un cargador ASI](https://github.com/thelink2012/modloader/blob/master/doc/readme/Readme.md#installing-mod-loader). Se espera `modloader.asi` en la raíz de GTA. Los modelos y texturas deben usar los nombres que reconoce GTA San Andreas.

Para habilitarlo, fija `gameResourcesManifestUrl` en el `launcher-config.json` distribuido con el launcher. Usa la URL HTTPS directa de un servidor controlado por Legacy, sin redirecciones. Con `null` la función queda desactivada. Publica los archivos en `files/` junto al manifiesto. Por ejemplo, un manifiesto en `/samp037/manifest.json` lee `ped_test.dff` de `/samp037/files/ped_test.dff` en el mismo servidor.

El manifiesto tiene `schemaVersion: 1` y un arreglo `files` con `path`, `size` en bytes y `sha256` en hexadecimal minúsculo para cada archivo. Usa nombres de archivo planos, en minúsculas, con letras ASCII, números, guiones o guiones bajos y extensión `.dff` o `.txd`. Se admiten hasta 1024 archivos, 32 MiB por archivo y 512 MiB por paquete. Este ejemplo genera el manifiesto en PowerShell desde la carpeta de publicación.

```powershell
$files = Get-ChildItem -LiteralPath .\files -File | ForEach-Object {
    @{ path = $_.Name; size = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
}
@{ schemaVersion = 1; files = @($files) } | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 manifest.json
```

Sirve el manifiesto con revalidación o sin caché. Prepara los archivos de cada actualización antes de cambiar el manifiesto. Durante la sincronización del servidor, una respuesta incongruente se rechaza y el paquete local previo queda disponible para el próximo intento. Restringe los permisos de publicación al equipo responsable del contenido.

Al pulsar **Jugar a Legacy**, el launcher consulta el manifiesto y verifica el tamaño, la cabecera RenderWare y el SHA-256 de los archivos locales. Descarga únicamente los que falten o hayan cambiado. Verifica el paquete en una carpeta temporal antes de instalarlo y recupera el respaldo si se interrumpe el cambio. Si falla la comprobación, **Jugar a Legacy** permite reintentar y SA-MP permanece cerrado.

Usa otra carpeta de Mod Loader para mods personales. Si la carpeta reservada contiene archivos que el launcher no reconoce como propios, la actualización se detiene y conserva esos archivos. Quita una entrada del manifiesto para retirar el archivo administrado. Un manifiesto con `files: []` retira todos los recursos administrados.

## Cliente CEF

Desde 0.1.6 el launcher comprueba los archivos CEF al abrirse y al cambiar la carpeta. Al pulsar **Jugar a Legacy**, reutiliza la comprobación correcta en memoria solo si los archivos requeridos conservan sus metadatos; si cambian, vuelve a verificar los hashes correspondientes. Si falta, está desactualizado o no se puede verificar, descarga la versión oficial 1.4.1 desde GitHub, comprueba el tamaño y SHA-256 del paquete y los binarios principales, e instala el cliente completo antes de abrir SA-MP. El paquete pesa unos 176 MB. Las instalaciones antiguas, incluso si están completas, se actualizan una vez. Los archivos sustituidos se conservan en una carpeta `.legacy-cef-respaldo-*` dentro de la carpeta del juego.

Cierra GTA y SA-MP antes de actualizar. El launcher verifica los archivos principales y el marcador de instalación al volver a jugar; no vuelve a descargar un cliente válido. Los otros mods no se modifican. El aporte necesita un cargador ASI para que GTA pueda ejecutar `cef.asi`. Si la descarga falla, vuelve a pulsar **Jugar a Legacy** para reintentar.

## Estructura

- `main.cjs` y `preload.cjs`: ventana de Electron y API limitada para la interfaz.
- `lib/settings.cjs`: validación y guardado de preferencias.
- `lib/samp.cjs`: consulta del servidor y apertura de SA-MP.
- `renderer/`: interfaz en HTML, CSS y JavaScript, sin servicios externos.
- `assets/`: ilustración original de la ciudad e iconos del launcher.
- `test/backend.test.cjs`: pruebas de preferencias, consultas UDP y apertura del cliente.

## Notas para testers

Cada nueva versión debe incluir `release-notes/vX.Y.Z.md`, con una lista breve en español de cambios reales y visibles para los jugadores. El flujo de publicación exige ese archivo y lo usa como descripción de GitHub Releases; el tracker lo muestra automáticamente. Las notas pueden corregirse sin recompilar ni sustituir los instaladores publicados. No se deben incluir credenciales, detalles privados ni cambios que todavía no se hayan implementado.
