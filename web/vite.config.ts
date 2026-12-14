import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8080';
  const panelProxy = { target: proxyTarget, changeOrigin: true };
  const apiProxy = {
    '/api': panelProxy,
    '/healthz': panelProxy,
    '/openapi.yaml': panelProxy,
  };

  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        ...apiProxy,
        '/wiki/docs': {
          target: 'http://127.0.0.1:5174',
          changeOrigin: true,
          ws: true,
        },
      },
    },
    preview: {
      host: '127.0.0.1',
      proxy: apiProxy,
    },
    build: {
      target: 'es2022',
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom', 'react-router-dom'],
            antd: ['antd', '@ant-design/icons'],
            echarts: ['echarts'],
          },
        },
      },
    },
  };
});
