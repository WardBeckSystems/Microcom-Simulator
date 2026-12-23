/**
 * The Vite configuration of the pages and the tests.
 *
 * Why a separate file: Vite reads it. It defines the two builds, the development proxy to the Python engine and the vitest
 * options.
 */
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/** The address of the Python engine. Why: the development server sends /ws and /api to it. */
const ENGINE = '127.0.0.1:8048';

/**
 * Gives the configuration of the two builds.
 *
 * - `vite build` → dist/ for the Python engine. mcommatrix/server.py serves /panel/F01/PNL01 and /assets/ from the
 *   root, so the assets are absolute.
 * - `vite build --mode static` → dist-static/ for a static host such as GitHub Pages under each sub-path. The assets
 *   are relative, and the engine runs in the browser.
 *
 * Why: one source gives the engine's pages and the static site.
 */
export default defineConfig(({ mode }) => ({
  base: mode === 'static' ? './' : '/',
  worker: { format: 'es' },
  build: {
    outDir: mode === 'static' ? 'dist-static' : 'dist',
    // (`rolldownOptions` is the Vite 8 name of the old `rollupOptions`.)
    rolldownOptions: {
      input: {
        matrix: resolve(import.meta.dirname, 'matrix.html'),
        panel: resolve(import.meta.dirname, 'panel.html'),
        mc3: resolve(import.meta.dirname, 'mc3.html'),
        emu: resolve(import.meta.dirname, 'emu.html'),
        // The keys of one station in a row, for a taskbar frame (the APK.audio OS footer).
        strip: resolve(import.meta.dirname, 'strip.html'),
        // The landing page, only on the static site (the Python server has its own / route).
        ...(mode === 'static' ? { index: resolve(import.meta.dirname, 'index.html') } : {}),
      },
    },
  },
  server: {
    proxy: {
      '/ws': { target: `ws://${ENGINE}`, ws: true },
      '/api': { target: `http://${ENGINE}` },
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
}));
