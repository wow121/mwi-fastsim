import { defineConfig } from "vite"
import { fileURLToPath } from "node:url"
import { execSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import vue from "@vitejs/plugin-vue"

// short commit shown next to the version (empty outside a git checkout)
let commit = ""
try {
  commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
} catch {}

// content hash of the files in public/ that the browser build fetches: their names never change, so without it a
// browser can pair a new app with the engine or game data it cached from the last release ("unknown stat …")
const fileHashes = {}
for (const f of ["engine/mwi_engine.wasm", "data/gamedata.json", "data/gamedata-test.json"]) {
  const p = fileURLToPath(new URL(`public/${f}`, import.meta.url))
  if (fs.existsSync(p)) fileHashes[f] = createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12)
}

// "./": works from any path (static hosting); @app: the shared logic in ../node/app
export default defineConfig({
  base: "./",
  plugins: [vue()],
  define: { __COMMIT__: JSON.stringify(commit), __FILE_HASHES__: JSON.stringify(fileHashes) },
  resolve: { alias: { "@app": fileURLToPath(new URL("../node/app", import.meta.url)) } },
  worker: { format: "es" },
  server: { proxy: { "/api": "http://127.0.0.1:8765" }, fs: { allow: [".."] } },
  build: { chunkSizeWarningLimit: 2000 },
})
