// 弹窗输入冒烟：打开 /board → 点击「新建任务」→ 检查输入框是否被遮挡/可输入。
// 用法：node scripts/modal-input-test.mjs  （需 preview + 带 CDP 的 Chrome）
const BASE = process.env.SMOKE_BASE || 'http://localhost:4173'
const CDP = process.env.CDP_PORT || '9224'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()
  const target = list.find((t) => t.type === 'page')
  if (!target) throw new Error('no page target')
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
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = () => rej(new Error('ws error'))
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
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
  await send('Page.navigate', { url: BASE + '/board' })
  await sleep(1500)

  const clicked = await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes('新建任务'));
    if (!b) return 'no-button';
    b.click();
    return 'clicked';
  })()`)
  console.log('click new-task:', clicked)
  await sleep(500)
  const beforeFocus = await evalJs(`({ tag: document.activeElement?.tagName, cls: document.activeElement?.className })`)
  console.log('activeElement right after open:', JSON.stringify(beforeFocus))

  const info = await evalJs(`(() => {
    const dlg = document.querySelector('.dialog');
    if (!dlg) return { dialog: false };
    const inp = dlg.querySelector('input');
    if (!inp) return { dialog: true, input: false };
    const r = inp.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const cs = getComputedStyle(inp);
    return {
      dialog: true, input: true,
      inputClass: inp.className, placeholder: inp.placeholder,
      disabled: inp.disabled, readOnly: inp.readOnly,
      pointerEvents: cs.pointerEvents, color: cs.color, bg: cs.backgroundColor,
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      topElementTag: top?.tagName, topElementClass: top?.className,
      topInsideDialog: !!top && dlg.contains(top),
    };
  })()`)
  console.log('modal info:', JSON.stringify(info, null, 2))

  // 聚焦 + 输入
  await evalJs(`document.querySelector('.dialog input')?.focus(); 'ok'`)
  await send('Input.insertText', { text: '测试输入abc' })
  await sleep(300)
  const value = await evalJs(`document.querySelector('.dialog input')?.value ?? '(none)'`)
  console.log('after insertText, input value =', JSON.stringify(value))

  // 若被遮挡，尝试点击输入框位置
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: (info.rect?.x || 0) + 40, y: (info.rect?.y || 0) + 18, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: (info.rect?.x || 0) + 40, y: (info.rect?.y || 0) + 18, button: 'left', clickCount: 1 })
  await sleep(200)
  const active = await evalJs(`document.activeElement?.tagName + '.' + document.activeElement?.className`)
  console.log('activeElement after click:', active)

  ws.close()
  if (!info.input || info.disabled || info.readOnly || value !== '测试输入abc' || info.topInsideDialog === false) {
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})
