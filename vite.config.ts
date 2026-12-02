import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// https://vite.dev/config/
export default defineConfig({
  // DuckDB loads a platform-specific native `.node` binary. Rolldown's
  // dependency optimizer must not try to parse that binary as JavaScript.
  optimizeDeps: {
    exclude: [
      '@duckdb/node-api',
      '@duckdb/node-bindings',
      '@duckdb/node-bindings-linux-x64',
    ],
  },
  ssr: {
    external: ['@duckdb/node-api', '@duckdb/node-bindings'],
  },
  server: {
    port: 3000,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    tailwindcss(),
    tanstackStart({
      srcDirectory: 'src',
    }),
    react(),
    nitro({
      // Keep DuckDB's native .node binding out of the Nitro JS bundle.
      traceDeps: ['@duckdb/node-api'],
    }),
  ],
})
