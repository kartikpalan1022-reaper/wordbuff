// Entry point that `bun run build` bundles into api/[...route].js for Vercel Functions.
// The bundle keeps @libsql/client external, so Vercel installs it from package.json.

import { handleVercelNodeRequest } from './vercel'

export default handleVercelNodeRequest
