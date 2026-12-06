import { cp, lstat, mkdtemp, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const frontend = fileURLToPath(new URL('../', import.meta.url))
const backend = fileURLToPath(new URL('../../backend/', import.meta.url))
const webRoot = join(backend, 'wwwroot')
const work = await mkdtemp(join(backend, '.frontend-build-'))
const staged = join(work, 'new')
const backup = join(work, 'previous')
let movedPrevious = false
let installed = false

try {
  await build({ root: frontend, build: { outDir: staged, copyPublicDir: false, emptyOutDir: false } })
  const publicDir = join(frontend, 'public')
  for (const entry of await readdir(publicDir, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === 'chart' || entry.isSymbolicLink()) continue
    await cp(join(publicDir, entry.name), join(staged, entry.name), {
      recursive: true,
      filter: async source => !(await lstat(source)).isSymbolicLink(),
    })
  }
  if (!(await stat(join(staged, 'index.html'))).isFile()) {
    throw new Error('前端构建没有生成 index.html')
  }

  const current = await lstat(webRoot).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (current) {
    if (!current.isDirectory() || current.isSymbolicLink()) {
      throw new Error('backend/wwwroot 必须是普通目录')
    }
    await rename(webRoot, backup)
    movedPrevious = true
  }
  await rename(staged, webRoot)
  installed = true
  console.log('前端构建已写入 backend/wwwroot')
} finally {
  if (movedPrevious && !installed) await rename(backup, webRoot)
  if (dirname(await realpath(work)) !== await realpath(backend)) {
    throw new Error('临时构建目录不在 backend 内')
  }
  await rm(work, { recursive: true, force: true })
}
