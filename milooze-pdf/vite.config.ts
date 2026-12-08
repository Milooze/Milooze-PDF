import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { fileURLToPath } from 'node:url';

// pdf.js a besoin, à l'exécution, de ses CMaps (polices CJK), de ses polices
// standard (PDF sans polices incorporées), de ses décodeurs wasm (JPX, JBIG2)
// et de ses profils ICC. On les copie tels quels sous /pdfjs/.
const PDFJS_ASSETS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const OCR_LANGUAGES = ['fra', 'eng'];

// Sous Vitest (Node), HarfBuzz utilise le vrai module « module » ; dans le
// navigateur, sa branche Node est morte : un substitut évite l'externalisation.
const browserShims = process.env.VITEST ? [] : [{ find: /^module$/, replacement: fileURLToPath(new URL('./src/lib/shims/module.ts', import.meta.url)) }];

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    viteStaticCopy({
      targets: [
        ...PDFJS_ASSETS.map((dir) => ({
          src: `node_modules/pdfjs-dist/${dir}/*`,
          dest: `pdfjs/${dir}`,
          rename: { stripBase: true as const },
        })),
        // OCR hors ligne : worker, cœur wasm (variantes LSTM) et modèles de langue.
        { src: 'node_modules/tesseract.js/dist/worker.min.js', dest: 'tesseract', rename: { stripBase: true } },
        { src: 'node_modules/tesseract.js-core/tesseract-core-*lstm.wasm.js', dest: 'tesseract/core', rename: { stripBase: true } },
        ...OCR_LANGUAGES.map((lang) => ({
          src: `node_modules/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`,
          dest: 'tesseract/lang',
          rename: { stripBase: true as const },
        })),
      ],
    }),
  ],
  resolve: {
    alias: [{ find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }, ...browserShims],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
