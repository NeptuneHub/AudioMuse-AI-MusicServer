import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const backend = 'http://localhost:8080'

export default defineConfig({
  plugins: [react()],
  server: { port: 3000, proxy: { '/api': backend, '/rest': backend } },
  build: {
    outDir: 'build',
    assetsDir: 'static',
    target: ['chrome80', 'edge80', 'firefox78', 'safari13.1', 'ios13.4'],
  },
  test: { environment: 'jsdom', globals: true, mockReset: true },
})
