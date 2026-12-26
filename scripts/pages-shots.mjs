// 为 GitHub Pages 落地页截取应用界面图（需 preview 运行在 :4173 + Chrome CDP）。
import { writeFileSync } from 'node:fs'

const BASE = process.env.SHOT_BASE || 'http://localhost:4173'
const CDP = process.env.CDP_PORT || '9235'
const OUT = process.env.SHOT_OUT || 'docs/assets/screenshots'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()
const target = list.find((t) => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString())
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(m.error.message)) : resolve(m.result)
  }
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) })
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++id
  pending.set(n, { resolve, reject })
  ws.send(JSON.stringify({ id: n, method, params }))
})
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result?.value
}
await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

const shots = [
  { name: 'board', route: '/board' },
  { name: 'files', route: '/files' },
  { name: 'versions', route: '/versions' },
  { name: 'stats', route: '/stats', openDate: true },
  { name: 'summary', route: '/summary' },
]
for (const s of shots) {
  await send('Page.navigate', { url: BASE + s.route })
  await sleep(1600)
  if (s.openDate) {
    await evalJs(`(() => { const b = document.querySelector('.adp-trigger'); if (b) b.click(); return !!b })()`)
    await sleep(700)
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`${OUT}/${s.name}.png`, Buffer.from(shot.data, 'base64'))
  console.log('saved', `${OUT}/${s.name}.png`)
}
ws.close()
