#!/usr/bin/env node
/**
 * 行迹 · 下拉框优化提案：截图 + 自检脚本
 *
 * 自行启动 headless Chrome（与截图同一次 bash 调用），通过 CDP 驱动交互并截图。
 * 用法：node scripts/mockups/dropdown/capture.mjs [--only=hero,gallery]
 * 产物：docs/mockups/dropdown/preview-*.png
 * 约束：只读页面；不改应用代码；不引入依赖。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(HERE, '../../..')
const PAGE = pathToFileURL(join(ROOT, 'docs/mockups/dropdown/index.html')).href
const OUT = join(ROOT, 'docs/mockups/dropdown')
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7)?.split(',').filter(Boolean) || null

mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const userDir = mkdtempSync(join(tmpdir(), 'xingji-dd-'))
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-software-rasterizer',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,1000',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

function fail(msg) {
  console.error(`\n✗ ${msg}`)
  try { chrome.kill('SIGTERM') } catch {}
  try { rmSync(userDir, { recursive: true, force: true }) } catch {}
  process.exit(1)
}

let port
for (let i = 0; i < 100; i++) {
  const f = join(userDir, 'DevToolsActivePort')
  if (existsSync(f)) { port = readFileSync(f, 'utf8').split('\n')[0]; break }
  await sleep(100)
}
if (!port) fail('Chrome 未启动（找不到 DevToolsActivePort）')

let list = []
for (let i = 0; i < 60; i++) {
  try {
    list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    if (list.some((t) => t.type === 'page')) break
  } catch {}
  await sleep(100)
}
const target = list.find((t) => t.type === 'page')
if (!target) fail('找不到页面 target')

const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
const consoleErrors = []
ws.onmessage = (e) => {
  const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString())
  if (m.id && pending.has(m.id)) {
    const { resolve: res, reject } = pending.get(m.id)
    pending.delete(m.id)
    m.error ? reject(new Error(m.error.message)) : res(m.result)
  } else if (m.method === 'Runtime.exceptionThrown') {
    consoleErrors.push('EXCEPTION: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
  } else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    consoleErrors.push(`console.${m.params.type}: ` + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
  }
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket 连接失败')) })
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq
  pending.set(id, { resolve: res, reject: rej })
  ws.send(JSON.stringify({ id, method, params }))
})
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
const key = async (k, code, vk) => {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
}
const sleep2 = sleep

await send('Page.enable')
await send('Runtime.enable')

const failures = []
const checks = []
function check(cond, label) {
  if (cond) { checks.push('PASS ' + label); console.log('  PASS', label) }
  else { failures.push(label); checks.push('FAIL ' + label); console.log('  FAIL', label) }
}

async function load(w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: PAGE })
  await sleep(1200)
  // 确保字体与脚本完成
  for (let i = 0; i < 20; i++) {
    const ready = await ev(`document.readyState === 'complete' && !!window.__dropdownDemo`)
    if (ready) break
    await sleep(100)
  }
  await sleep(250)
}

async function scrollTo(selector, offset = 76) {
  await ev(`(() => { document.documentElement.style.scrollBehavior = 'auto'; const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; window.scrollTo(0, Math.round(el.getBoundingClientRect().top + window.scrollY - ${offset})); return window.scrollY; })()`)
  await sleep(280)
}

async function run(js) {
  if (!js) return null
  return ev(`(async () => { ${js} })()`)
}

async function capture(name, { w = 1440, h = 1000, scroll = null, scrollOffset = 76, js = '', keys = null, wait = 420, expectPanel = true, expectModal = false } = {}) {
  const out = join(OUT, name)
  console.log(`\n▸ ${name} (${w}×${h})`)
  await load(w, h)
  if (scroll) await scrollTo(scroll, scrollOffset)
  if (js) {
    const r = await run(js)
    if (r !== null && r !== undefined) console.log('  JS:', JSON.stringify(r))
    await sleep(wait)
  }
  if (keys) {
    for (const k of keys) {
      await key(k.key, k.code, k.vk)
      await sleep(k.wait ?? 160)
    }
  }
  const info = await ev(`(() => {
    const p = window.__dropdownDemo?.panelRect?.();
    const active = window.__dropdownDemo?.state?.().active || null;
    const overflowX = document.documentElement.scrollWidth - innerWidth;
    const content = document.querySelector('.app-content');
    const contentOverflow = content ? content.scrollWidth - content.clientWidth : 0;
    const panelInDialog = !!(document.querySelector('.as-panel') && document.querySelector('.as-panel').closest('.ui-dialog'));
    return { active, p, overflowX, contentOverflow, panelInDialog, y: Math.round(scrollY) };
  })()`)
  console.log('  info:', JSON.stringify(info))
  if (info.overflowX > 0) { failures.push(`${name}: 页面横向溢出 ${info.overflowX}px`); console.log('  FAIL 页面横向溢出', info.overflowX) }
  if (expectPanel && info.active) {
    const p = info.p
    const ok = p && p.left >= 0 && p.top >= 0 && p.right <= w + 0.5 && p.bottom <= h + 0.5
    check(!!ok, `${name}: 面板在 ${w}×${h} 视口内且未裁切 ${p ? `[${Math.round(p.left)},${Math.round(p.top)} → ${Math.round(p.right)},${Math.round(p.bottom)}]` : 'no panel'}`)
    if (expectModal) check(info.panelInDialog === false, `${name}: 弹窗内面板 Teleport 到 body（不在 dialog 内）`)
  }
  if (w <= 1024 && info.contentOverflow > 1) { failures.push(`${name}: app-content 横向溢出 ${info.contentOverflow}px`); console.log('  FAIL app-content 横向溢出', info.contentOverflow) }
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(out, Buffer.from(shot.data, 'base64'))
  console.log('  saved', out)
}

/* ============================ 截图任务 ============================ */
const jobs = {
  hero: () => capture('preview-hero.png', {
    js: `window.__dropdownDemo.open('hero-topic'); return true;`,
    expectPanel: true,
  }),

  compare: () => capture('preview-compare.png', {
    scroll: '#diagnosis',
    js: `window.__dropdownDemo.open('compare-topic'); return true;`,
  }),

  gallery: () => capture('preview-gallery.png', {
    scroll: '#gallery',
  }),

  states: () => capture('preview-states.png', {
    scroll: '.state-grid',
  }),

  open: () => capture('preview-open.png', {
    scroll: '#gallery',
    js: `window.__dropdownDemo.open('lab'); return true;`,
    wait: 500,
  }),

  search: () => capture('preview-search.png', {
    scroll: '#gallery',
    js: `window.__dropdownDemo.open('lab'); await new Promise(r => setTimeout(r, 260)); window.__dropdownDemo.typeSearch('模型'); return true;`,
    wait: 420,
  }),

  grouped: () => capture('preview-grouped.png', {
    scroll: '#gallery',
    js: `window.__dropdownDemo.lab('models'); await new Promise(r => setTimeout(r, 200)); window.__dropdownDemo.open('lab'); return true;`,
    wait: 450,
  }),

  'keyboard-focus': () => capture('preview-keyboard-focus.png', {
    scroll: '#gallery',
    js: `window.__dropdownDemo.lab('restore'); await new Promise(r => setTimeout(r, 220)); (() => { const host = document.querySelector('#lab-host'); const b = document.createElement('button'); b.id = '__kbd_start'; b.textContent = 'x'; b.style.cssText = 'position:absolute;left:-9999px;top:0'; host.parentNode.insertBefore(b, host); b.focus(); })(); return true;`,
    keys: [
      { key: 'Tab', code: 'Tab', vk: 9, wait: 200 },
      { key: 'ArrowDown', code: 'ArrowDown', vk: 40, wait: 220 },
      { key: 'ArrowDown', code: 'ArrowDown', vk: 40, wait: 200 },
    ],
    wait: 250,
  }),

  modal: () => capture('preview-modal.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('newtask'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('nt-topic'); return true;`,
    expectModal: true,
    wait: 480,
  }),

  export: () => capture('preview-export.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('export'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('ex-status'); return true;`,
    expectModal: true,
    wait: 480,
  }),

  models: () => capture('preview-models.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('models'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('rt-chat-default'); return true;`,
    wait: 480,
  }),

  settings: () => capture('preview-settings.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('settings'); await new Promise(r => setTimeout(r, 250)); return true;`,
    wait: 350,
  }),

  versions: () => capture('preview-versions.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('versions'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('v-doc'); return true;`,
    wait: 480,
  }),

  restore: () => capture('preview-restore.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('versions'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.restore(105); await new Promise(r => setTimeout(r, 260)); window.__dropdownDemo.openNoFocus('v-restore-mode'); await new Promise(r => setTimeout(r, 200)); window.__dropdownDemo.choose('v-restore-mode', 'overwrite'); return true;`,
    wait: 420,
  }),

  archive: () => capture('preview-archive.png', {
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('archive'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('ar-type'); return true;`,
    wait: 480,
  }),

  'chat-search': () => capture('preview-chat-search.png', {
    h: 1100,
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('chatsearch'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('cs-model'); return true;`,
    wait: 480,
  }),

  '1024': () => capture('preview-1024.png', {
    w: 1024,
    h: 900,
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('board'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.openNoFocus('sc-board-topic'); return true;`,
    wait: 450,
  }),

  '1024-modal': () => capture('preview-1024-modal.png', {
    w: 1024,
    h: 900,
    scroll: '#appFrame',
    js: `window.__dropdownDemo.setScene('export'); await new Promise(r => setTimeout(r, 250)); window.__dropdownDemo.open('ex-status'); return true;`,
    expectModal: true,
    wait: 450,
  }),

  rollout: () => capture('preview-rollout.png', {
    h: 1050,
    scroll: '#rollout',
  }),

  decisions: () => capture('preview-decisions.png', {
    h: 1000,
    scroll: '#decisions',
  }),
}

const JOB_ORDER = ['hero', 'compare', 'gallery', 'states', 'open', 'search', 'grouped', 'keyboard-focus', 'modal', 'export', 'models', 'settings', 'versions', 'restore', 'archive', 'chat-search', '1024', '1024-modal', 'rollout', 'decisions']
const keys = ONLY || JOB_ORDER
for (const k of keys) {
  if (!jobs[k]) fail(`未知截图任务：${k}（可用：${Object.keys(jobs).join(', ')}）`)
  await jobs[k]()
}

console.log('\n================ 汇总 ================')
const pass = checks.filter((c) => c.startsWith('PASS')).length
console.log(`面板/布局断言：${pass} 通过 / ${failures.length} 失败`)
if (consoleErrors.length) {
  console.log('浏览器控制台错误：\n' + consoleErrors.join('\n'))
  failures.push('浏览器控制台存在错误')
} else {
  console.log('浏览器控制台错误：0')
}
if (failures.length) {
  console.error('\n✗ 失败：\n- ' + failures.join('\n- '))
  ws.close()
  chrome.kill('SIGTERM')
  await sleep(200)
  try { rmSync(userDir, { recursive: true, force: true }) } catch {}
  process.exit(1)
}
console.log('\n✓ 全部截图完成且布局断言通过。')
ws.close()
chrome.kill('SIGTERM')
await sleep(200)
try { rmSync(userDir, { recursive: true, force: true }) } catch {}
process.exit(0)
