# Sound Master

[English](README.md)

Extensión de GNOME Shell que agrega lo que les falta a los menús de sonido del panel rápido: puedes renombrar y ocultar dispositivos de audio, y controlar la supresión de ruido de [HushMic](https://github.com/Fovty/hushmic) sin abrir una terminal.

<p>
  <img src="docs/screenshots/output-edit.png" width="300" alt="Menú de salida en modo edición">
  <img src="docs/screenshots/noise-filter.png" width="300" alt="Menú del filtro de ruido">
</p>

## Funciones

**Renombrar y ocultar dispositivos.** Los menús de salida y de entrada traen un interruptor con un lápiz junto a *Configuración de sonido*. Al activarlo, cada dispositivo muestra dos botones: el lápiz lo renombra y el ojo lo oculta. Los ocultos se ven atenuados mientras editas y desaparecen del menú normal.

<p>
  <img src="docs/screenshots/output-menu.png" width="300" alt="Menú de salida con nombres personalizados">
  <img src="docs/screenshots/input-edit.png" width="300" alt="Menú de entrada en modo edición">
</p>

- No se puede ocultar el dispositivo en uso ni el último visible de cada lista, así que siempre queda una salida y una entrada a mano.
- Las apps, como las grabadoras y los navegadores, leen PipeWire directamente y no ven lo que oculta el menú. Cuando todos los dispositivos de una tarjeta de sonido están ocultos, la extensión apaga la tarjeta (perfil *off*) para que desaparezca de todas partes, y la vuelve a encender con su perfil anterior cuando muestras cualquiera de sus dispositivos. Una tarjeta con la salida o la entrada en uso nunca se apaga.

**Filtro de ruido (HushMic).** Un botón *Filtro de ruido* en el panel rápido enciende y apaga HushMic. Su menú tiene:

- *Intensidad*: el límite de atenuación de HushMic, de Suave (15 dB) a Máxima (40 dB).
- *Volumen de la voz*: ganancia extra después del filtro, de 0 a +12 dB, porque la supresión de ruido baja la voz.
- *Probar el filtro*: graba 5, 10 o 20 segundos del micrófono físico y del filtrado a la vez, reproduce las dos tomas y dice cuánto ruido de fondo se quitó.
- *Opciones*: *Usar siempre el mic trasero* y *Mostrar barra del micrófono* (ver abajo).

Si HushMic se detiene (reinicio de PipeWire, audífonos conectados), la extensión lo vuelve a iniciar y deja su micrófono como entrada predeterminada. También oculta el icono naranja de «grabando» que las capturas internas de HushMic dejarían encendido todo el tiempo: el icono solo aparece cuando una app de verdad usa el micrófono.

**Usar siempre el mic trasero** (apagado por defecto). Pensado para placas de escritorio con códec Realtek (como el ALC897) que tienen el selector ALSA *Input Source*. Al conectar audífonos la entrada puede pasar al puerto del mic delantero, a veces con +30 dB de ganancia. Con esta opción, la extensión vuelve al puerto trasero y mantiene fijo el volumen del micrófono físico (36 % por defecto, porque a 100 % PipeWire sube también la ganancia del hardware y la señal satura).

**Mostrar barra del micrófono** (apagado por defecto). Mantiene la barra de volumen del micrófono en el panel rápido aunque ninguna app esté grabando.

## Requisitos

- GNOME Shell 51
- PipeWire con `pipewire-pulse` (`pactl`) y WirePlumber
- Para el filtro de ruido: [HushMic](https://github.com/Fovty/hushmic), con `hushmic` en el `PATH` o en `~/.local/bin`, como unidad de usuario `hushmic.service`. Sin HushMic, renombrar y ocultar siguen funcionando y el botón dice *HushMic no instalado*.
- Para la prueba del filtro: `pw-record` y `pw-play` (vienen con PipeWire)
- Para *Usar siempre el mic trasero*: `alsa-utils` (`alsactl`, `amixer`)

## Instalación

Última versión, con un solo comando:

```bash
curl -fsSL https://raw.githubusercontent.com/wfpaisa/sound-master/main/install.sh | sh
```

El script descarga el zip de la última versión publicada en GitHub (o lo construye desde `main` si aún no hay ninguna), lo instala y lo activa. En Wayland, cierra sesión y vuelve a entrar para cargarlo.

Desde un zip descargado:

```bash
gnome-extensions install --force sound-master@wfpaisa.shell-extension.zip
```

Desde el código:

```bash
git clone https://github.com/wfpaisa/sound-master.git
cd sound-master
./build.sh
gnome-extensions install --force dist/sound-master@wfpaisa.shell-extension.zip
```

`build.sh` necesita `gnome-extensions`, `glib-compile-schemas` y `msgfmt` (gettext).

## Volumen de la voz dentro del filtro

La extensión busca en el grafo del filtro de HushMic un nodo llamado `gain` que use el plugin `linear` incorporado en PipeWire. Si lo encuentra, *Volumen de la voz* cambia en vivo el multiplicador de ese nodo con `pw-cli`, y la barra del micrófono de GNOME se queda en 100 %. Si no existe, sube el volumen de la fuente de HushMic, y la barra marca más de 100 %.

Para tener la ganancia dentro del filtro, agrega este nodo al final del grafo y enlaza la salida del nodo anterior con `gain:In`:

```
{ type = builtin name = gain label = linear control = { "Mult" = 1.0 "Add" = 0.0 } }
```

No hay limitador: con mucha ganancia, una voz fuerte puede saturar.

## Configuración

Todo se guarda con GSettings en `/org/gnome/shell/extensions/sound-master/`. Los menús cubren las opciones habituales; estas claves se pueden cambiar con `dconf-editor` o `gsettings`:

| Clave | Por defecto | Qué hace |
| --- | --- | --- |
| `raw-mic-volume` | `36` | Volumen fijo (%) del mic físico cuando *Usar siempre el mic trasero* está activo |
| `alsa-card` | `'PCH'` | Tarjeta ALSA con el selector *Input Source* |
| `custom-names` | `{}` | Nombres personalizados |
| `hidden-devices` | `[]` | Dispositivos ocultos |
| `cards-off` | `{}` | Tarjetas que apagó la extensión, con el perfil a restaurar |

## Traducciones

Disponible en inglés, español, portugués de Brasil, francés y alemán. Para agregar un idioma, crea `po/<código>.po` a partir de `po/sound-master@wfpaisa.pot` (por ejemplo con `msginit -l <código> -i po/sound-master@wfpaisa.pot -o po/<código>.po`), tradúcelo y ejecuta `./build.sh`.

## Desinstalar

```bash
gnome-extensions uninstall sound-master@wfpaisa
```

Las tarjetas que apagó la extensión siguen apagadas. Para encenderlas, elige uno de sus dispositivos en Configuración > Sonido o ejecuta `pactl set-card-profile <tarjeta> <perfil>`.

## Publicar una versión (mantenedores)

```bash
./build.sh
gh release create v1.0.0 dist/sound-master@wfpaisa.shell-extension.zip --title "v1.0.0"
```

El instalador siempre toma el zip de la última versión publicada.
