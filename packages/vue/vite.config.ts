import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import dts from 'vite-plugin-dts';

export default defineConfig({
  plugins: [
    vue(),
    dts({
      tsconfigPath: './tsconfig.json',
      include: ['env.d.ts', 'src'],
      exclude: ['tests'],
      rollupTypes: false,
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    cssCodeSplit: false,
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'VaulterMailVue',
      fileName: 'vaulter-mail-vue',
      formats: ['es'],
    },
    rollupOptions: {
      external: ['vue', '@vaulter/mail-runtime'],
      output: {
        exports: 'named',
        assetFileNames: (assetInfo) => {
          if (assetInfo.names?.some((n) => n.endsWith('.css'))) {
            return 'vaulter-mail-vue.css';
          }
          return '[name][extname]';
        },
      },
    },
  },
});
