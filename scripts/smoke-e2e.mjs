// 前端冒烟测试：headless Chrome + CDP 遍历关键路由，收集运行时错误/控制台 error。
// 用法：node scripts/smoke-e2e.mjs   （需先启动 vite preview 与带 --remote-debugging-port 的 Chrome）
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4173'
const CDP = process.env.CDP_PORT || '9222'
const ROUTES = [
  '/board',
  '/projects',
  '/files',
  '/versions',
  '/archive',
  '/chat',
  '/models',
  '/stats',
  '/settings',
  '/summary',
  '/search',
  '/task/1',
]

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function getPageTarget() {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()
  return list.find((t) => t.type === 'page')
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.id = 0
    this.pending = new Map()
    this.handlers = []
  }
  ready() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve()
      this.ws.onerror = (e) => reject(new Error('ws error'))
    })
  }
  on(fn) {
    this.handlers.push(fn)
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  handleMessage(data) {
    const msg = JSON.parse(data)
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
    } else {
      for (const h of this.handlers) h(msg)
    }
  }
  start() {
    this.ws.onmessage = (e) => this.handleMessage(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString())
  }
}

const target = await getPageTarget()
if (!target) {
  console.error('no page target')
  process.exit(2)
}
const client = new CDPClient(target.webSocketDebuggerUrl)
await client.ready()
client.start()

const errors = []
let currentRoute = ''
client.on((msg) => {
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails
    errors.push({ route: currentRoute, kind: 'exception', text: d.exception?.description || d.text })
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    const t = msg.params.type
    if (t === 'error' || t === 'warning') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
      errors.push({ route: currentRoute, kind: `console.${t}`, text })
    }
  } else if (msg.method === 'Log.entryAdded') {
    const l = msg.params.entry
    if (l.level === 'error') errors.push({ route: currentRoute, kind: 'log.error', text: l.text })
  }
})

await client.send('Page.enable')
await client.send('Runtime.enable')
await client.send('Log.enable')

let failed = 0
for (const route of ROUTES) {
  currentRoute = route
  try {
    await client.send('Page.navigate', { url: BASE + route })
    await sleep(1400)
    const res = await client.send('Runtime.evaluate', {
      expression: `({ title: document.title, appLen: (document.querySelector('#app')?.innerText || '').length, body: (document.querySelector('#app')?.innerText || '').slice(0, 60) })`,
      returnByValue: true,
    })
    const { title, appLen, body } = res.result.value
    const ok = appLen > 0
    if (!ok) failed++
    console.log(`[${ok ? 'OK ' : 'BAD'}] ${route}  appLen=${appLen}  title=${JSON.stringify(title)}  text=${JSON.stringify(body.replace(/\n/g, ' | '))}`)
  } catch (e) {
    failed++
    console.log(`[ERR] ${route}  ${e.message}`)
  }
}

const realErrors = errors.filter((e) => e.kind !== 'console.warning')
console.log(`\n=== runtime errors: ${realErrors.length} (warnings: ${errors.length - realErrors.length}) ===`)
for (const e of realErrors.slice(0, 40)) console.log(`  [${e.route}] ${e.kind}: ${String(e.text).slice(0, 240)}`)
process.exit(failed > 0 || realErrors.length > 0 ? 1 : 0)
