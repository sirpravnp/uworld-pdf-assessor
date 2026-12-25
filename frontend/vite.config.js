import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const isStatic = process.env.VITE_STATIC_MODE === 'true'

export default defineConfig({
  base: isStatic ? './' : '/',
  plugins: [react()],
  build: {
    outDir: isStatic ? '../docs' : 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/media': 'http://127.0.0.1:8000',
    },
  },
})
