#!/usr/bin/env node
/**
 * 一条命令发版（四个插件仓库共用同一份）：
 *   npm run release -- patch "一句话说明"
 *   npm run release -- --current "按 package.json 现有版本发"
 *   npm run release -- minor --note "..." --publish
 *   npm run release -- patch "..." --dry-run        # 只看流程，不写文件
 *
 * 默认顺序：检查 → 验证（语法 + npm test）→ 升版本 → 写 CHANGELOG → git commit + tag →（可选）npm publish。
 * 只依赖 node 内置模块；`--dry-run` 只打印将要发生的事，不写文件、不提交。
 * push 不自动做：发版提交和 tag 推不推、什么时候推，留给人决定。
 *
 * 与仓库约定：
 * - 语法检查对存在的入口文件（index.js / index-db.js / client.js）逐个跑 node --check；
 * - 测试直接跑 package.json 的 `test` 脚本，没有就跳过；`--skip-tests` 可显式跳过；
 * - `docs/CHANGELOG.md` 不存在时自动建，条目插在最新版本之前。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const PKG = join(ROOT, 'package.json')
const DOCS = join(ROOT, 'docs')
const CHANGELOG = join(DOCS, 'CHANGELOG.md')
const SEMVER = /^\d+\.\d+\.\d+$/
const ENTRY_FILES = ['index.js', 'index-db.js', 'client.js']

const argv = process.argv.slice(2)
const flags = new Set(argv.filter((arg) => arg.startsWith('--')))
const words = argv.filter((arg) => !arg.startsWith('--'))
const valueOf = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`${name}=`))
  return hit ? hit.slice(name.length + 1) : null
}

const dryRun = flags.has('--dry-run')
const publish = flags.has('--publish')
const noGit = flags.has('--no-git')
const allowDirty = flags.has('--allow-dirty')
const current = flags.has('--current')
const skipTests = flags.has('--skip-tests')

// --current 时版本已经升好，所有非 flag 词都是说明；否则第一个词是级别，第二个才是说明。
let kind = 'patch'
let note = valueOf('--note')
if (current) {
  if (!note) note = words.join(' ')
} else {
  kind = words[0] && !SEMVER.test(words[0]) ? words[0] : 'patch'
  if (!note) note = words[1] ?? ''
}

function die(message) {
  console.error(`发布中止：${message}`)
  process.exit(1)
}

function run(command, args, extra = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...extra })
  if (result.error) die(`跑不起来 ${command}（${result.error.message}）`)
  return result.status ?? 1
}

function git(args, capture = false) {
  const result = spawnSync('git', args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  })
  if (result.error) die(`git 不可用：${result.error.message}`)
  return result
}

function bump(version, level) {
  const [major, minor, patch] = version.split('.').map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

if (!existsSync(PKG)) die('找不到 package.json')
const pkg = JSON.parse(readFileSync(PKG, 'utf8'))
const from = String(pkg.version || '')
if (!SEMVER.test(from)) die(`package.json 里的版本不是 x.y.z：${from}`)

let next = from
if (flags.has('--version')) {
  next = valueOf('--version')
  if (!SEMVER.test(next)) die(`--version 需要 x.y.z，收到 ${next}`)
} else if (!current) {
  if (!['patch', 'minor', 'major'].includes(kind)) die(`未知的版本级别 "${kind}"，只能是 patch / minor / major`)
  next = bump(from, kind)
}
if (!note) note = `发布 v${next}`

// 发版前工作区必须是干净的，否则 commit 会把没想发的改动一起带进去
if (!noGit && !dryRun && !allowDirty) {
  const status = git(['status', '--porcelain'], true).stdout.trim()
  if (status) die('工作区不干净。先提交/暂存，或加 --allow-dirty（会把当前所有改动一起提交）')
}
if (!noGit && !dryRun) {
  const tagged = git(['tag', '-l', `v${next}`], true).stdout.trim()
  if (tagged) die(`tag v${next} 已存在，先换个版本或删掉旧 tag`)
}

console.log(`\n发布 ${from} → ${next}${dryRun ? '（dry-run，不写文件）' : ''}`)
console.log(`说明：${note}`)
if (!noGit) console.log(`将提交并打 tag：v${next}（不会自动 push）`)

// 先验证再改文件：检查失败时仓库保持原样
console.log('\n[1/3] 语法与测试')
for (const file of ENTRY_FILES) {
  if (!existsSync(join(ROOT, file))) continue
  if (run(process.execPath, ['--check', file]) !== 0) die(`${file} 语法检查不通过`)
}
if (!pkg.scripts || !pkg.scripts.test) {
  console.log('（package.json 没有 test 脚本，跳过测试）')
} else if (skipTests) {
  console.log('（--skip-tests：跳过 npm test）')
} else {
  // Windows 上 npm 是 .cmd，必须过 shell 才能被执行
  if (run('npm', ['test'], { shell: process.platform === 'win32' }) !== 0) die('npm test 不通过')
}

if (dryRun) {
  console.log('\ndry-run 结束：没有写 package.json / CHANGELOG，也没有提交。')
  process.exit(0)
}

console.log('\n[2/3] 版本与 CHANGELOG')
pkg.version = next
writeFileSync(PKG, `${JSON.stringify(pkg, null, 2)}\n`)

if (!existsSync(DOCS)) mkdirSync(DOCS, { recursive: true })
if (!existsSync(CHANGELOG)) writeFileSync(CHANGELOG, '# CHANGELOG\n')
const text = readFileSync(CHANGELOG, 'utf8')
const heading = `## v${next}`
if (!text.includes(heading)) {
  const date = (() => {
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })()
  const entry = `${heading} — ${date}（${note}）\n\n- ${note}`
  const lines = text.split('\n')
  // 插在最新的版本条目之前；没有条目就接在 `# CHANGELOG` 标题后
  let at = lines.findIndex((line) => /^## v?\d/.test(line))
  if (at === -1) at = lines.length
  lines.splice(at, 0, ...entry.split('\n'), '')
  writeFileSync(CHANGELOG, lines.join('\n'))
}

console.log(noGit ? '\n[3/3] 跳过提交（--no-git）' : '\n[3/3] 提交')
if (!noGit) {
  if (run('git', ['add', '-A']) !== 0) die('git add 失败')
  if (run('git', ['commit', '-m', `release: v${next}`]) !== 0) die('git commit 失败')
  if (run('git', ['tag', '-a', `v${next}`, '-m', `v${next}`]) !== 0) die('git tag 失败')
}
if (publish) {
  if (pkg.private) die('package.json 里是 private:true，npm 不会收；要发布先去掉 private 再重跑')
  // Windows 上 npm 是 .cmd，必须过 shell 才能被执行
  const command = process.platform === 'win32' ? 'npm publish' : 'npm'
  const args = process.platform === 'win32' ? [] : ['publish']
  if (run(command, args, { shell: process.platform === 'win32' }) !== 0) die('npm publish 失败')
}

console.log(`\n完成：v${next}${publish ? '（已 publish）' : ''}`)
if (!noGit) console.log('还需要你手动推：git push --follow-tags')
