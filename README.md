# Hydra Labs · Consola virtual

QEMU x86 en WebAssembly corre en el navegador del visitante. La prueba integrada arranca un disquete de diagnóstico sin descargar ningún sistema operativo. Para Windows XP o Linux, elegí una ISO x86 de arranque BIOS. El disco persiste en el almacenamiento local del navegador. El motor descarga unos 41 MB. El máximo configurable del invitado en esta compilación es 1536 MiB.

## Publicar en GitHub Pages

En Settings → Pages → Build and deployment, elegí GitHub Actions. El archivo index.html está en la raíz del repositorio. El workflow de main descarga y verifica el motor, arranca la máquina de diagnóstico en Chromium, comprueba video y teclado y publica si la prueba pasa. Bajo este repositorio la dirección esperada es https://vhydralabs.github.io/Virtual-Machine-WEB/.

## Ejecutar en tu equipo

Desde la carpeta del repositorio, ejecutá `python3 scripts/prepare.py` y luego `python3 -m http.server 8181 --directory dist`. Abrí http://localhost:8181/. El primer acceso puede recargar la página una vez para habilitar los hilos de WebAssembly mediante un service worker. Las ISO y los discos se leen en el equipo que abre la consola.

## Video y rendimiento

El worker lee la VRAM de la VGA estándar en la memoria compartida de QEMU. Admite texto BIOS y modos VBE de 15, 16, 24 y 32 bits. Compara los cuadros y transfiere solo las filas modificadas a WebGL 2 o Canvas 2D. El contador mide actualizaciones de imagen por segundo.

Los créditos del motor y firmware están en creditos.html. El script scripts/firmware-test.py reconstruye el sector de arranque de diagnóstico.
