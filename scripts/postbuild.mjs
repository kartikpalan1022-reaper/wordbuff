// Prepares dist/ for Freebuff Sites: strips the files its uploader refuses (hidden files and
// source maps), then fails the build if the browser bundle carries the answers, which must
// stay in the Worker.
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist', import.meta.url))

function clean(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith('.') || name.endsWith('.map')) {
      rmSync(path, { recursive: true, force: true })
      continue
    }
    if (statSync(path).isDirectory()) clean(path)
  }
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

clean(dist)

const source = readFileSync(new URL('../src/worker/data/puzzles.ts', import.meta.url), 'utf8')
const answers = [...source.matchAll(/"([a-z]{5})"/g)].map((match) => match[1])
const client = files(join(dist, 'client'))
  .filter((path) => /\.(js|html|css|json)$/.test(path))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')
// A few answers are ordinary words the page uses too ("toast", "light"); a leaked list is hundreds.
const leaked = answers.filter((word) => client.includes(`"${word}"`) || client.includes(`'${word}'`))
if (leaked.length > 30) {
  console.error(`The browser bundle contains ${leaked.length} answers (${leaked.slice(0, 5).join(', ')}...). Keep src/worker out of src/client.`)
  process.exit(1)
}
console.log(`postbuild: dist ready; ${leaked.length} of ${answers.length} answers appear in the browser bundle as ordinary words`)
