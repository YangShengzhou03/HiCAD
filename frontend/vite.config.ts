import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

/* 开发时的后端端口（`npm run dev` 在 8081 起 backend）；launcher 部署链路不走这里。
 * ConfigEnv 上没有 `env` 字段，从它读取会让 vitest 与 vite 自身都在加载配置时崩溃。 */
const HICAD_PORT = process.env.HICAD_PORT || 8081;

export default defineConfig(() => ({
  /* UI 一律挂根路径：开发 http://localhost:8080/，生产 http://127.0.0.1:8081/；
   * 构建产物仍输出到 backend/dist/ui（与 dist/server 同层），由服务端把 / 映射进去。 */
  base: '/',
  /* Element Plus 全量引入（main.ts app.use(ElementPlus)），不再走按需导入插件。 */
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
      '@shared': resolve(import.meta.dirname, '../backend/src/shared')
    }
  },
  server: {
    port: 8080,
    fs: { allow: [resolve(import.meta.dirname, '..')] },
    proxy: {
      '/api': { target: `http://127.0.0.1:${HICAD_PORT}` },
      '/vendor': { target: `http://127.0.0.1:${HICAD_PORT}` },
      '/assets': { target: `http://127.0.0.1:${HICAD_PORT}` },
      '/files': { target: `http://127.0.0.1:${HICAD_PORT}` }
    }
  },
  build: {
    outDir: resolve(import.meta.dirname, '../backend/dist/ui'),
    emptyOutDir: true, /* 只清 backend/dist/ui：绝不指向 backend/dist 根，否则会删掉 dist/server */
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        /* Vite 8 用 Rolldown 打包：manualChunks 的对象写法不认，改用 codeSplitting.groups。 */
        codeSplitting: {
          groups: [
            { name: 'vendor', test: /node_modules[\\/](vue|@vue|pinia|vue-router)[\\/]/ },
            { name: 'element', test: /node_modules[\\/](element-plus|@element-plus)[\\/]/ },
            { name: 'three', test: /node_modules[\\/]three[\\/]/ }
          ]
        }
      }
    }
  }
}));
