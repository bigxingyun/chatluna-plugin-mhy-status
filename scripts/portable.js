import { mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
const root = fileURLToPath(new URL('../', import.meta.url))
if (!process.argv[2] || !process.env.npm_execpath) throw Error('请使用 npm run portable -- <新建目录路径>')
const out = resolve(process.argv[2])
mkdirSync(out)
for (const item of ['package.json', 'package-lock.json', 'README.md', 'src', 'index.js', 'scripts']) {
  cpSync(join(root, item), join(out, item), { recursive: true })
}
execFileSync(
  process.execPath,
  [process.env.npm_execpath, 'ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'],
  { cwd: out, stdio: 'inherit' }
)
const url = pathToFileURL(join(out, 'index.js')).href
writeFileSync(
  join(out, 'chatluna.local.example.yml'),
  [
    '# 把此条目添加到现有插件列表。移动插件目录后请更新下面的路径。',
    '- id: mhy-status',
    '  name: ' + JSON.stringify(url),
    '  config:',
    '    GI:',
    '      stage: trial',
    '      source: cloud-cn',
    '      servers: [天空岛]',
    '      targets: []',
    ''
  ].join('\n')
)
console.log(out)
