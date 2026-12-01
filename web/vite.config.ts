import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  // Dev-only: share server/.env so test ports/targets live in one place.
  // Shell env still wins; production build ignores the `server` block below.
  const env = { ...loadEnv(mode, path.resolve(__dirname, '../server'), ''), ...process.env };
  return {
    plugins: [vue()],
    server: {
      host: env.WEB_HOST || '0.0.0.0',
      port: parseInt(env.WEB_PORT || '', 10) || 5000,
      proxy: {
        '/api': {
          target: env.SERVER_URL || 'http://127.0.0.1:3000',
          changeOrigin: true,
          // Disable proxy timeout for SSE connections
          configure: (proxy) => {
            proxy.on('error', (err) => {
              console.error('[vite proxy error]', err.message);
            });
          }
        }
      }
    }
  };
});
