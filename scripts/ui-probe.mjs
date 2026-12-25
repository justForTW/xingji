// UI 遮挡诊断：截图 + 找出大面积 fixed/absolute 元素 + 关键点最上层元素。
// 用法：node scripts/ui-probe.mjs （需 preview + CDP Chrome）
import { writeFileSync } from 'node:fs'

const BASE = process.env.SMOKE_BASE || 'http://localhost:4173'
const CDP = process.env.CDP_PORT || '9230'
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

for (const route of ['/board', '/files']) {
  await send('Page.navigate', { url: BASE + route })
  await sleep(1500)
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const out = `/tmp/xingji-${route.replace('/', '')}.png`
  writeFileSync(out, Buffer.from(shot.data, 'base64'))
  console.log('screenshot:', out)

  const probe = await evalJs(`(() => {
    const big = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 20000) continue;
      const zi = cs.zIndex === 'auto' ? 0 : Number(cs.zIndex);
      big.push({
        tag: el.tagName, cls: String(el.className || '').slice(0, 50),
        pos: cs.position, z: zi, pe: cs.pointerEvents,
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        text: (el.innerText || '').slice(0, 30).replace(/\\n/g, '|'),
      });
    }
    big.sort((a, b) => b.z - a.z);
    // 关键点最上层元素
    const pts = [[300, 300], [600, 400], [900, 600], [1100, 500], [200, 500]];
    const top = pts.map(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return el ? { x, y, tag: el.tagName, cls: String(el.className || '').slice(0, 40) } : { x, y, none: true };
    });
    return { big: big.slice(0, 15), top };
  })()`)
  console.log(JSON.stringify(probe, null, 2))
}
ws.close()
