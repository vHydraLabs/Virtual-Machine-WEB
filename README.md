# Hydra Labs · Web VM

[**Abrir la consola · Launch the VM**](https://vhydralabs.github.io/Virtual-Machine-WEB/) · [English instructions](#english)

## Español

Hydra Labs emula una PC x86 en tu navegador con QEMU y WebAssembly. Tu equipo ejecuta la máquina. Si elegís una ISO, el navegador la lee directamente de tu dispositivo.

La consola abre en inglés. Para ver los controles de esta guía, elegí **Español** en el selector de idioma.

**Probala en un minuto**

1. Abrí la consola y dejá seleccionado **Prueba de arranque**. El disquete de prueba viene incluido.
2. Tocá **Encender máquina**. En el primer arranque se descargan unos 41 MB del motor.
3. Cuando veas `HYDRA BOOT OK`, hacé clic en la pantalla y escribí algo para probar el teclado.

Para asignar 4 u 8 GiB al invitado en una Mac, usá el lanzador local. [QEMU en tu Mac](https://vhydralabs.github.io/Virtual-Machine-WEB/mac.html)

**Arrancá tu propia ISO**

En **Configuración**, elegí **Linux x86** o la versión de **Windows** y tocá **Elegir ISO local**. Usá una imagen x86 que arranque con BIOS. Podés escribir cualquier cantidad entera de RAM entre 128 y 2047 MiB y elegir, uno o dos núcleos y un disco de 2, 8 16, 32 o 64 GiB.

Para probar **Raye Linux amd64**, dejá la RAM vacía y **Arranque Linux** en **Automático**. La consola carga el kernel y el initrd desde la ISO y asigna 2047 MiB. Podés seguir los mensajes del kernel en el registro de arranque bajo la pantalla. Elegí **Menú BIOS de la ISO** para usar las opciones originales de GRUB. Cada perfil muestra su RAM automática. Los perfiles Windows de XP a 11 preparan recursos y un disco independiente para cada versión. Windows 11 requiere 4 GB de RAM, UEFI con capacidad de arranque seguro y TPM 2.0. El perfil experimental usa BIOS y tiene un máximo de 2047 MiB.

Si instalás el sistema, apagá la VM desde el invitado. En el siguiente arranque elegí el mismo perfil, quitá la ISO y encendé la máquina. El disco se conserva en ese navegador. Si borrás los datos del sitio, también se borra el disco.

## English

Hydra Labs runs an x86 PC in your browser using QEMU and WebAssembly. Your device does the emulation and reads any ISO you select locally. The console opens in English. The language menu also offers Spanish and remembers your choice in this browser.

**Try the built-in boot disk**

1. Open the console and leave **Boot test** selected.
2. Click **Start machine**. The first boot downloads about 41 MB for the emulator.
3. When you see `HYDRA BOOT OK`, click the guest screen and type a few characters.

Use the local QEMU launcher to assign 4 or 8 GiB to a guest on a Mac. [QEMU on your Mac](https://vhydralabs.github.io/Virtual-Machine-WEB/mac.html)

**Boot your own ISO**

Under **Settings**, choose **Linux x86** or your **Windows** version, then click **Choose local ISO** to select a BIOS-bootable x86 image. Enter any whole number from 128 to 2047 MiB of RAM and choose one or two CPU cores, and a 2, 8, 16, 32 or 64 GiB virtual disk.

For **Raye Linux amd64**, leave RAM empty and use **Automatic**. The VM loads the kernel and initrd from your ISO and requests 2047 MiB. Follow kernel messages in the boot log underneath the display. Choose **ISO boot menu (BIOS)** for the original GRUB menu. Each profile shows its own automatic RAM setting. Windows profiles from XP to 11 keep separate disks. Windows 11 requires 4 GB of RAM, Secure Boot-capable UEFI and TPM 2.0. Its experimental profile uses legacy BIOS with up to 2047 MiB of RAM.

After installing an OS, shut it down from inside the guest. To boot it again, select the same profile, remove the ISO with **Remove ISO**, and power on. The disk stays in that browser. Clearing site data erases it.

## Virtual disks · Discos virtuales

Open **Virtual disks** in Settings to inspect, rename, grow or delete a disk. Existing installations appear automatically. Browser disks show their logical image-file length. Mac disks show allocated storage. Shut down a guest to edit its disk. After expanding the virtual disk, extend the guest partition to use the extra space.

Desde **Discos virtuales** podés ver, renombrar, ampliar y borrar los discos de esta consola. El nombre visible conserva el vínculo con el sistema instalado. La confirmación de borrado identifica el disco que vas a eliminar.

## Ethernet and display · Ethernet y pantalla

The Mac launcher includes user-mode NAT with DHCP and DNS. In the browser, select **Technical settings → Network → Ethernet gateway** and connect your own c2w-net gateway. [Setup instructions](https://vhydralabs.github.io/Virtual-Machine-WEB/network.html)

El lanzador de Mac comparte Internet por NAT. En GitHub Pages, elegí **Opciones técnicas → Red → Pasarela Ethernet** y conectá tu pasarela c2w-net. El selector permite elegir Intel E1000, Realtek RTL8139 o VirtIO según los controladores del invitado.

On the web, select **Technical settings → Capture target → 30, 60 or 120 Hz** before starting the VM. In packed 24- and 32-bit standard VGA modes the browser reads shared video memory and the active page directly. WebGL keeps two page textures and uploads changed rows. During boot the compatibility display decodes indexed VGA and standard driver-programmed planar VGA using the guest palette, at up to 15 updates per second. The FPS counter counts distinct guest frames drawn. Hover over it for the 95th-percentile interval between frames. The guest workload and the physical display also determine the motion you see.

En la web, elegí **Opciones técnicas → Frecuencia de captura → 30, 60 o 120 Hz** antes de encender la VM. Durante el arranque, el visor de compatibilidad lee los píxeles y la paleta del invitado en modos VGA indexados y planares compatibles, hasta 15 veces por segundo. El contador mide los cuadros distintos dibujados. En una pantalla de 120 Hz, cada refresco dura unos 8,33 ms. La prueba **Browser VM video benchmark** de GitHub Actions arranca dos animaciones x86 a 1024 × 768 durante 30 segundos cada una y verifica los cambios de píxeles.

Both consoles offer 30, 60 and 120 Hz capture targets. **Hide overlay** and the eye button in full screen hide or restore the FPS and exit controls. **Alt + Shift + H** also toggles them in full screen.

## Desarrollo local · Local development

Desde la raíz del repositorio / From the repository root:

```sh
python3 scripts/prepare.py
python3 -m http.server 8181 --directory dist
```

[localhost:8181](http://localhost:8181/)

GitHub Actions prueba el arranque, la pantalla y el teclado en Chrome antes de publicar en GitHub Pages. / GitHub Actions checks boot, display and keyboard input in Chrome before deploying to GitHub Pages.

[Pruebas y despliegues · Builds and deployments](https://github.com/vHydraLabs/Virtual-Machine-WEB/actions/workflows/pages.yml) · [Motor y licencias · Engine credits and licenses](https://vhydralabs.github.io/Virtual-Machine-WEB/creditos.html)

Hecho por Hydra Labs.
