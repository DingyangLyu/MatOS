// Executes as the workspace user, with no gateway database or host filesystem.
import { readdir, readFile, realpath, lstat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { buildMatOSAssetRegistry, getMatOSAssetSubgraph } from '../src/matos/assets/registry'
import { loadMatOSAssets } from '../src/matos/assets/loadAssets'

const { project, refs } = await Bun.stdin.json()
const registry = buildMatOSAssetRegistry(await loadMatOSAssets(project))
const result = new Map<string, { path: string; data: string }[]>()
let bytes = 0
let files = 0
async function collect(root: string, dir: string, output: { path: string; data: string }[]) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.') || ['node_modules', '__pycache__'].includes(item.name)) continue
    const path = join(dir, item.name)
    if (item.isSymbolicLink() || (await realpath(path)) !== path)
      throw Error('Asset links cannot be shared')
    if (item.isDirectory()) await collect(root, path, output)
    else {
      const stat = await lstat(path)
      bytes += stat.size
      if (!stat.isFile() || stat.nlink !== 1 || ++files > 256 || bytes > 10 * 1024 * 1024)
        throw Error('Invalid or oversized asset')
      output.push({ path: relative(root, path), data: (await readFile(path)).toString('base64') })
    }
  }
}
for (const ref of refs) {
  const assets = getMatOSAssetSubgraph(registry, ref)
  if (!assets.length) throw Error('Unknown asset reference')
  for (const asset of assets) {
    if (result.has(asset.canonicalKey)) continue
    const root = dirname(asset.manifestPath)
    if (
      !root.startsWith('/opt/matos/distribution/') &&
      !root.startsWith('/home/node/state/matos/workspace/.matos/') &&
      !root.startsWith(project + '/.matos/')
    )
      throw Error('Only owned assets can be shared')
    if (!root.includes('/assets/') && !root.includes('/benchmark-assets/'))
      throw Error('Expected asset folder')
    const output: { path: string; data: string }[] = []
    await collect(root, root, output)
    result.set(asset.canonicalKey, output)
  }
}
console.log(JSON.stringify([...result.values()]))
