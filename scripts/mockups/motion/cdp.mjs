// cdp.mjs — 极简 headless Chrome CDP 辅助（零依赖；Node >= 22 使用内置 WebSocket）。
// 故意把 Chrome 的启动/退出放在同一个脚本生命周期内：启动 → 连接 → 调用方执行 → close() 杀进程并清理 profile。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function launchChrome({ port, width = 1280, height = 900 } = {}) {
  const cdpPort = port || 9400 + Math.floor(Math.random() * 300)
  const profile = mkdtempSync(join(tmpdir(), 'xingji-motion-chrome-'))
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-software-rasterizer',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--force-color-profile=srgb',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
    'about:blank',
  ]
  const proc = spawn(CHROME_PATH, args, { stdio: 'ignore' })
  let wsUrl = null
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode != null) break
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl
        break
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(100)
  }
  if (!wsUrl) {
    try {
      proc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    throw new Error(`Chrome CDP 未就绪（port ${cdpPort}）`)
  }

  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'))
  })

  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString())
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
    } else if (msg.method) {
      const list = listeners.get(msg.method)
      if (list) list.forEach((fn) => fn(msg.params))
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, [])
    listeners.get(method).push(fn)
  }
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '页面 JS 执行异常')
    }
    return r.result?.value
  }
  const close = async () => {
    try {
      ws.close()
    } catch {
      /* ignore */
    }
    try {
      proc.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    await sleep(260)
    try {
      proc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
  return { send, on, evalJs, close, cdpPort, proc }
}

/** 开启 Page/Runtime/Log 并收集页面报错（console.error / 未捕获异常 / 网络错误）。 */
export async function wireDiagnostics(cdp) {
  const errors = []
  const warnings = []
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails
    errors.push(`未捕获异常: ${d?.exception?.description || d?.text || 'unknown'}`)
  })
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args || [])
      .map((a) => a.value ?? a.description ?? (a.type === 'object' ? '[object]' : ''))
      .join(' ')
    if (p.type === 'error') errors.push(`console.error: ${text}`)
    else if (p.type === 'warning') warnings.push(`console.warn: ${text}`)
  })
  cdp.on('Log.entryAdded', (p) => {
    const e = p.entry
    if (!e) return
    if (e.level === 'error') errors.push(`log.error(${e.source}): ${e.text}`)
    else if (e.level === 'warning') warnings.push(`log.warn(${e.source}): ${e.text}`)
  })
  return { errors, warnings }
}

/** 把元素在页面文档坐标系中的矩形返回给 Page.captureScreenshot 的 clip。 */
export async function elementClip(cdp, selector) {
  const r = await cdp.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
  })()`)
  if (!r) throw new Error(`找不到元素: ${selector}`)
  return r
}

/** 截取元素（PNG Buffer）；clip.scale 可放大分辨率。 */
export async function screenshotElement(cdp, selector, scale = 1) {
  const clip = await elementClip(cdp, selector)
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: true,
    clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale },
  })
  return Buffer.from(shot.data, 'base64')
}
