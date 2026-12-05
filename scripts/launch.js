const { fork, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const runtime = path.join(root, 'runtime')
const toolsDirectory = path.join(runtime, 'tools')
const pidFile = path.join(runtime, 'launcher.pid')
const originFile = path.join(runtime, 'local-url.txt')
const publicUrlFile = path.join(runtime, 'public-url.txt')
const flags = new Set(process.argv.slice(2))
const wantsPublic = flags.has('--public')

let child
let tunnel
let ownsLaunch = false
let stopping = false

function openBrowser(url) {
  if (flags.has('--no-browser')) return
  const [command, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
  const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
  browser.on('error', () => console.log('请在浏览器打开 ' + url))
  browser.unref()
}

function readText(filename) {
  try {
    return fs.readFileSync(filename, 'utf8').trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

function claimLauncher() {
  fs.mkdirSync(runtime, { recursive: true })
  const pid = Number(readText(pidFile))
  if (Number.isSafeInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      if (error.code !== 'ESRCH') return false
    }
  }
  if (fs.existsSync(pidFile)) {
    // Another launcher may have just created the file and still be writing it.
    if (!pid && Date.now() - fs.statSync(pidFile).mtimeMs < 10_000) return false
    fs.unlinkSync(pidFile)
  }
  try {
    fs.writeFileSync(pidFile, String(process.pid), { flag: 'wx' })
    ownsLaunch = true
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const process = spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options })
    process.once('error', reject)
    process.once('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(command + ' 退出，状态 ' + code))
    })
  })
}

async function ensureDependencies() {
  const dependencies = Object.keys(require('../package.json').dependencies)
  const runtimePresent = dependencies.every(name => {
    try {
      return Boolean(require.resolve(name, { paths: [root] }))
    } catch {
      return false
    }
  })
  const installedLock = readText(path.join(root, 'node_modules', '.package-lock.json'))
  if (runtimePresent && installedLock) {
    const expected = require('../package-lock.json').packages
    try {
      const installed = JSON.parse(installedLock).packages || {}
      const current = Object.entries(expected).every(([location, item]) =>
        !location || item.dev || item.optional || installed[location]?.version === item.version)
      if (current) return
    } catch {
      // A partial npm install is repaired below.
    }
  }

  console.log('正在同步三中杀依赖，首次启动和版本更新需要网络。')
  const windows = process.platform === 'win32'
  const localNpm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (windows && fs.existsSync(localNpm)) {
    await run(process.execPath, [localNpm, 'ci', '--no-audit', '--no-fund'])
    return
  }
  await run(windows ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { shell: windows })
}

async function cloudflaredExecutable() {
  if (process.env.SZS_CLOUDFLARED) return path.resolve(process.env.SZS_CLOUDFLARED)
  const platform = process.platform
  const architecture = ({ x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'arm' })[process.arch]
  if (!architecture || !['win32', 'darwin', 'linux'].includes(platform)) {
    throw new Error('当前系统需要自行安装 cloudflared 并设置 SZS_CLOUDFLARED。')
  }
  fs.mkdirSync(toolsDirectory, { recursive: true })
  const executable = path.join(toolsDirectory, 'cloudflared' + (platform === 'win32' ? '.exe' : ''))
  if (fs.existsSync(executable)) return executable

  const assetName = platform === 'win32'
    ? 'cloudflared-windows-' + (architecture === '386' ? '386' : 'amd64') + '.exe'
    : 'cloudflared-' + platform + '-' + architecture + (platform === 'darwin' ? '.tgz' : '')
  console.log('正在从 Cloudflare 官方发布页获取联机组件。')
  const metadata = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'szs-pro-max-launcher' },
    signal: AbortSignal.timeout(25_000),
  })
  if (!metadata.ok) throw new Error('联机组件发布页暂时不可用。')
  const { assets } = await metadata.json()
  const asset = assets.find(item => item.name === assetName)
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error('找不到含校验码的联机组件。')
  const download = executable + '.download'
  try {
    // curl honors an HTTPS proxy on networks where Node's direct TLS request cannot reach the asset host.
    const assetUrl = new URL(asset.browser_download_url)
    if (assetUrl.origin !== 'https://github.com' || !assetUrl.pathname.startsWith('/cloudflare/cloudflared/releases/download/')) {
      throw new Error('联机组件下载地址无效。')
    }
    try {
      const response = await fetch(assetUrl, { signal: AbortSignal.timeout(100_000) })
      if (!response.ok) throw new Error('联机组件下载失败。')
      fs.writeFileSync(download, Buffer.from(await response.arrayBuffer()), { mode: 0o755 })
    } catch {
      await run(platform === 'win32' ? 'curl.exe' : 'curl', [
        '--fail', '--silent', '--show-error', '--location', '--retry', '2',
        '--max-time', '120', '--output', download, assetUrl.href,
      ])
    }
    const checksum = createHash('sha256').update(fs.readFileSync(download)).digest('hex')
    if ('sha256:' + checksum !== asset.digest) throw new Error('联机组件校验失败。')
    if (platform !== 'win32') fs.chmodSync(download, 0o755)
    if (platform === 'darwin') await run('tar', ['-xzf', download, '-C', toolsDirectory, 'cloudflared'])
    else fs.renameSync(download, executable)
  } finally {
    fs.rmSync(download, { force: true })
  }
  return executable
}

function startServer() {
  return new Promise((resolve, reject) => {
    child = fork(path.join(root, 'server.js'), {
      cwd: root,
      env: {
        ...process.env,
        PORT: process.env.PORT || '0',
        SZS_PUBLIC_URL_FILE: publicUrlFile,
      },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    child.once('error', reject)
    child.once('exit', code => {
      reject(new Error('游戏服务退出，状态 ' + code))
      if (!stopping) stop(code || 1)
    })
    child.once('message', ({ port }) => resolve(port))
  })
}

function watchTunnel(command, args, findOrigin, timeoutMs) {
  if (stopping) return ''
  return new Promise((resolve, reject) => {
    const process = tunnel = spawn(command, args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let history = ''
    let publishedOrigin
    const deadline = setTimeout(() => {
      process.kill()
      reject(new Error('等候公网入口超时。\n' + history.trim().split('\n').slice(-3).join('\n')))
    }, timeoutMs)
    const read = chunk => {
      const output = history + chunk
      const origin = findOrigin(output)
      history = output.slice(-12000)
      if (stopping || !origin || origin === publishedOrigin) return
      const first = !publishedOrigin
      publishedOrigin = origin
      clearTimeout(deadline)
      fs.writeFileSync(publicUrlFile, origin)
      if (first) resolve(origin)
      else console.log('公网入口已更新 · ' + origin)
    }
    process.stdout.on('data', read)
    process.stderr.on('data', read)
    process.once('error', error => {
      clearTimeout(deadline)
      reject(error)
    })
    process.once('exit', code => {
      clearTimeout(deadline)
      if (publishedOrigin && readText(publicUrlFile) === publishedOrigin) fs.rmSync(publicUrlFile, { force: true })
      if (!publishedOrigin) reject(new Error('联机组件退出，状态 ' + code + '\n' + history.trim().split('\n').slice(-3).join('\n')))
      else if (!stopping) console.log('公网入口已关闭，本机和同一网络仍可进入。')
    })
  })
}

async function startCloudflareTunnel(url) {
  const executable = await cloudflaredExecutable()
  let announcedOrigin
  return watchTunnel(executable, ['tunnel', '--url', url, '--protocol', 'http2', '--no-autoupdate'], output => {
    announcedOrigin ||= output.match(/\|\s*(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\s*\|/i)?.[1]
    return /Registered tunnel connection/i.test(output) ? announcedOrigin : null
  }, 40_000)
}

function startBackupTunnel(url) {
  const windows = process.platform === 'win32'
  const options = [
    'BatchMode=yes', 'IdentitiesOnly=yes', 'IdentityFile=none', 'IdentityAgent=none',
    'ExitOnForwardFailure=yes', 'ConnectTimeout=8', 'ServerAliveInterval=20',
    'ServerAliveCountMax=2', 'StrictHostKeyChecking=accept-new',
    'UserKnownHostsFile=' + path.join(runtime, 'localhost-run-known-hosts'),
  ].flatMap(value => ['-o', value])
  const args = ['-T', '-F', windows ? 'NUL' : '/dev/null', ...options,
    '-R', '80:127.0.0.1:' + new URL(url).port, 'nokey@localhost.run']
  return watchTunnel(windows ? 'ssh.exe' : 'ssh', args, output =>
    [...output.matchAll(/tunneled with tls termination,\s*(https:\/\/[a-z0-9-]+\.app\.lhr\.life)\b/gi)].at(-1)?.[1], 20_000)
}

function stop(code) {
  if (stopping) return
  stopping = true
  if (tunnel && !tunnel.killed) tunnel.kill()
  if (child?.connected) child.disconnect()
  if (ownsLaunch) {
    fs.rmSync(originFile, { force: true })
    fs.rmSync(publicUrlFile, { force: true })
    fs.rmSync(pidFile, { force: true })
  }
  process.exitCode = code
}

async function main() {
  if (!claimLauncher()) {
    const existing = readText(originFile)
    if (existing) openBrowser(existing)
    console.log(wantsPublic && !readText(publicUrlFile)
      ? '三中杀已在本机运行。关闭已有启动窗口后，再双击公网联机启动。'
      : '三中杀已在运行或正在启动。' + (existing ? ' ' + existing : ''))
    return
  }
  fs.rmSync(publicUrlFile, { force: true })
  fs.rmSync(originFile, { force: true })
  await ensureDependencies()
  const port = await startServer()
  const url = 'http://127.0.0.1:' + port
  fs.writeFileSync(originFile, url)
  if (wantsPublic) {
    try {
      const publicUrl = await startCloudflareTunnel(url)
      if (publicUrl) console.log('公网入口 · ' + publicUrl)
    } catch {
      if (stopping) return
      console.log('Cloudflare 暂时无法建连，正在尝试 localhost.run 备用入口。')
      try {
        const publicUrl = await startBackupTunnel(url)
        if (publicUrl) console.log('公网入口 · ' + publicUrl)
      } catch (error) {
        console.log('公网入口暂时不可用，本机和同一网络仍可进入。')
        console.log(error.message)
      }
    }
  }
  if (stopping) return
  openBrowser(url)
  console.log('创建房间后点击「复制邀请」。对局期间请保持此窗口开启。')
}

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
process.on('exit', () => stop(process.exitCode || 0))
main().catch(error => {
  console.error(error.message)
  stop(1)
})
