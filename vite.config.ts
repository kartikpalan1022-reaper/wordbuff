import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

// `bun run dev` runs the site and its Worker together, with a local D1 database in .wrangler/.
export default defineConfig({
  plugins: [cloudflare({ inspectorPort: false })],
  server: { host: '127.0.0.1', port: Number(process.env.PORT) || 5401, strictPort: true },
  preview: { host: '127.0.0.1', port: Number(process.env.PORT) || 5401, strictPort: true },
})
