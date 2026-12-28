import { defineConfig, type Plugin } from 'vite';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

/**
 * Copia `public/` a `dist/` sin lo que el juego no carga.
 *
 * Vite copia la carpeta entera, y dentro están los originales de conversión:
 * 465 MB de `_src` y los modelos de los que salen los `-ligero`. No se borra
 * nada de `public/`; simplemente no viaja.
 */
export const NOT_SHIPPED = [
  /^_/,
  /^models\/(portal|fountain|core|shop-hero|shop-sabotage)\.glb$/,
  /^models\/.*\.png$/,
  // Los originales a tamaño completo. El juego pide siempre los `.png`.
  /^(icons|portraits)\/.*\.jpg$/,
  // Los héroes de la portada anterior; ya no los pide nadie.
  /^landing\/hero-(bulwark|oracle|talon|vesper).*\.jpg$/,
  // Apuntes nuestros: el juego no los lee y no hay por qué publicarlos.
  /\.md$/,
];

function shipPublic(): Plugin {
  let out = 'dist';
  let from = 'public';
  return {
    name: 'ship-public',
    apply: 'build',
    configResolved(config) {
      out = path.resolve(config.root, config.build.outDir);
      from = config.publicDir;
    },
    async closeBundle() {
      await cp(from, out, {
        recursive: true,
        filter: (source) => {
          const rel = path.relative(from, source).replaceAll('\\', '/');
          return !NOT_SHIPPED.some((rule) => rule.test(rel));
        },
      });
    },
  };
}

export default defineConfig({
  plugins: [shipPublic()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    strictPort: true,
    // La copia limpia de `tools/publicar.mjs` y las capturas viven aquí dentro:
    // sin esto, escribirlas recargaba la partida que hubiera abierta.
    watch: { ignored: ['**/publicar/**', '**/qa/**'] },
    // Models are rebuilt in place by `tools/fbx-to-creep.mjs` and keep the same
    // filename, so the browser happily serves whichever version it cached
    // first. That is not a theoretical risk: an orc and an archer were both
    // reported broken in the game while the files on disk were correct, and the
    // difference was a stale cache. Development reloads them every time;
    // production serves a fresh deploy anyway.
    headers: { 'Cache-Control': 'no-store' },
    // The client always connects to its own origin at /ws. In development that
    // is Vite, which forwards it to the match server (`npm run server`); in
    // production the match server serves the client itself, so the same URL
    // works with no configuration.
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
  build: {
    target: 'es2022',
    copyPublicDir: false,
    // El mapa de fuentes pesa cinco veces lo que el juego y lleva dentro el
    // código entero con sus comentarios. Para depurar uno construido:
    // `MAPAS=1 npm run build`.
    sourcemap: process.env.MAPAS === '1',
    chunkSizeWarningLimit: 2048,
    // Two pages, two bundles. The landing at `/` carries no three.js: it has to
    // paint on a phone over mobile data long before the game would have
    // finished downloading, and the game at `/play/` is what the player asks
    // for when they press Jugar.
    rollupOptions: {
      input: {
        landing: fileURLToPath(new URL('./index.html', import.meta.url)),
        game: fileURLToPath(new URL('./play/index.html', import.meta.url)),
      },
    },
  },
});
