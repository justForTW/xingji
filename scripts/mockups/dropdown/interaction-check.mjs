#!/usr/bin/env node
/**
 * 行迹 · 下拉框优化提案：交互 / 键盘 / ARIA / 1024 自检
 * 用法：node scripts/mockups/dropdown/interaction-check.mjs
 * 自行启动 headless Chrome；不引入依赖；只读页面。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(HERE, '../../..')
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PAGE = pathToFileURL(join(ROOT, 'docs/mockups/dropdown/index.html')).href
const userDir = mkdtempSync(join(tmpdir(), 'dd-test-'))
const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-software-rasterizer', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--hide-scrollbars', '--force-device-scale-factor=1', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let port
for (let i = 0; i < 80; i++) { const f = join(userDir, 'DevToolsActivePort'); if (existsSync(f)) { port = readFileSync(f, 'utf8').split('\n')[0]; break } await sleep(100) }
let list = []
for (let i = 0; i < 40; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (list.some((t) => t.type === 'page')) break } catch {} await sleep(100) }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const errors = []
ws.onmessage = (e) => {
  const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString())
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result) }
  else if (m.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
  else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')) })
const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })) })
const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value }
const key = async (k, code, vk) => {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
}
const assert = (cond, msg) => { if (cond) console.log('PASS', msg); else { console.log('FAIL', msg); failures.push(msg) } }
const failures = []
const scrollTo = async (sel) => { await ev(`(() => { document.documentElement.style.scrollBehavior='auto'; const el=document.querySelector(${JSON.stringify(sel)}); if(el) window.scrollTo(0, Math.round(el.getBoundingClientRect().top + scrollY - 76)); return scrollY; })()`); await sleep(250) }
const drag = (a, b, eps = 0.5) => Math.abs(a - b) <= eps

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: PAGE })
await sleep(1400)

// 1. auto open hero
assert(await ev(`window.__dropdownDemo.state().active`) === 'hero-topic', 'hero auto-opens on wide viewport')
let pr = await ev(`window.__dropdownDemo.panelRect()`)
assert(pr && pr.left >= 0 && pr.right <= pr.vw && pr.top >= 0 && pr.bottom <= pr.vh, 'hero panel inside viewport')
await key('Escape', 'Escape', 27)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'Esc closes hero panel')
assert(await ev(`window.__dropdownDemo.triggerFocused('hero-topic')`) === true, 'Esc returns focus to trigger')

// 2. board filters
await scrollTo('#appFrame')
await ev(`window.__dropdownDemo.setScene('board')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('sc-board-topic')`); await sleep(150)
assert(!!(await ev(`window.__dropdownDemo.choose('sc-board-topic', 2)`)), 'board: choose topic')
await sleep(120)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('2 / 10'), 'board: topic filter count 2/10')
await ev(`window.__dropdownDemo.clear('sc-board-topic')`); await sleep(120)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('10 / 10'), 'board: clear topic restores 10/10')
await ev(`window.__dropdownDemo.openNoFocus('sc-board-priority')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('sc-board-priority', '紧急')`); await sleep(150)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('1 / 10'), 'board: emergency priority count 1/10')
await ev(`document.querySelector('#boardClear').click()`); await sleep(120)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('10 / 10'), 'board: clear all restores 10/10')
await ev(`document.querySelector('#boardEnhance').click()`); await sleep(120)
assert(await ev(`Array.from(document.querySelectorAll('[data-enh]')).every(e => e.hidden)`), 'board: enhancement toggle hides status/topic')
await ev(`document.querySelector('#boardEnhance').click()`); await sleep(120)
assert(await ev(`Array.from(document.querySelectorAll('[data-enh]')).every(e => !e.hidden)`), 'board: enhancement toggle shows status/topic')

// typeahead non-searchable: closed trigger, key "高"
await ev(`window.__dropdownDemo.select('sc-board-priority').focus()`); await sleep(80)
await ev(`document.querySelector('[data-select="sc-board-priority"] .as-trigger').dispatchEvent(new KeyboardEvent('keydown', { key: '高', bubbles: true, cancelable: true }))`); await sleep(120)
const activeText = await ev(`document.querySelector('.as-panel .as-opt.is-active')?.innerText || ''`)
assert(activeText.includes('高'), 'typeahead: first char 高 focuses 高 option (' + activeText.replace(/\n/g, '|') + ')')
await ev(`document.querySelector('.as-panel .as-opt.is-active').click()`); await sleep(150)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('4 / 10'), 'click option selects 高; board count 4/10')

// 3. new task modal
await ev(`window.__dropdownDemo.setScene('newtask')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('nt-topic')`); await sleep(200)
pr = await ev(`window.__dropdownDemo.panelRect()`)
assert(pr && pr.left >= 0 && pr.right <= pr.vw && pr.top >= 0 && pr.bottom <= pr.vh, 'new task: panel inside viewport (' + JSON.stringify(pr) + ')')
assert(await ev(`!document.querySelector('.as-panel').closest('.ui-dialog')`), 'new task: panel is teleported outside dialog')
await ev(`window.__dropdownDemo.choose('nt-topic', 2)`); await sleep(120)
assert((await ev(`document.querySelector('#ntTopic .as-val-text').textContent`)).includes('模型与算力'), 'new task: topic selected')
await ev(`window.__dropdownDemo.openNoFocus('nt-strategy')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('nt-strategy', 'bind')`); await sleep(150)
assert(await ev(`!document.querySelector('#ntBindWrap').hidden`), 'new task: bind path input revealed by strategy')
await ev(`document.querySelector('#ntSubmit').click()`); await sleep(120)
assert(await ev(`!document.querySelector('#ntError').hidden`), 'new task: empty title shows error')
await ev(`document.querySelector('#ntTitle').value = '测试任务'; document.querySelector('#ntTitle').dispatchEvent(new Event('input', {bubbles:true})); document.querySelector('#ntSubmit').click()`); await sleep(150)
assert(await ev(`!!document.querySelector('.toast')`), 'new task: submit shows toast')
await ev(`document.querySelector('#ntCancel').click()`); await sleep(80)

// 4. export modal
await ev(`window.__dropdownDemo.setScene('export')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('ex-status')`); await sleep(150)
await ev(`window.__dropdownDemo.choose('ex-status', '已完成')`); await sleep(150)
assert((await ev(`document.querySelector('#exSummary').textContent`)).includes('已完成'), 'export: status updates summary')
await ev(`window.__dropdownDemo.clear('ex-status')`); await sleep(150)
assert((await ev(`document.querySelector('#exSummary').textContent`)).includes('全部状态（排除已取消）'), 'export: clear status resets to 全部状态（排除已取消）')
await ev(`window.__dropdownDemo.openNoFocus('ex-topic')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('ex-topic', 2)`); await sleep(150)
assert((await ev(`document.querySelector('#exSummary').textContent`)).includes('模型与算力'), 'export: topic updates summary')
await ev(`document.querySelectorAll('#exFormat button')[1].click()`); await sleep(120)
assert((await ev(`document.querySelector('#exSummary').textContent`)).includes('XLSX'), 'export: format segmented updates summary')

// 5. models routing
await ev(`window.__dropdownDemo.setScene('models')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('rt-chat-default')`); await sleep(150)
assert(await ev(`document.querySelectorAll('.as-panel .as-opt.is-disabled').length`) === 2, 'models: 2 disabled default options')
assert(await ev(`document.querySelector('.as-panel .as-opt.is-active')?.innerText.includes('行内 DeepSeek')`), 'models: selected default active')
await ev(`window.__dropdownDemo.choose('rt-chat-default', 2)`); await sleep(200)
assert(await ev(`window.__dropdownDemo.select('rt-chat-fallback').getValue()`) === null, 'models: choosing default matching fallback resets fallback')
await ev(`document.querySelector('#rtChatFallback .as-trigger').click()`); await sleep(180)
const fbDisabled = await ev(`document.querySelectorAll('.as-panel .as-opt.is-disabled').length`)
assert(fbDisabled >= 3, 'models: fallback disables current default + stopped models (count ' + fbDisabled + ')')
await key('Escape', 'Escape', 27); await sleep(120)
await ev(`document.querySelector('#rtChatAuth').click()`); await sleep(150)
assert(await ev(`document.querySelector('#rtChatFallback .as-trigger').getAttribute('aria-disabled')`) === 'true', 'models: unchecking auth disables fallback')
await ev(`document.querySelector('#rtChatAuth').click()`); await sleep(150)
assert(await ev(`document.querySelector('#rtChatFallback .as-trigger').getAttribute('aria-disabled')`) === 'false', 'models: checking auth re-enables fallback')
assert(await ev(`document.querySelector('#rtVersionFallback .as-trigger').getAttribute('aria-disabled')`) === 'true', 'models: version_summary fallback disabled when unauthorized')

// 6. settings
await ev(`window.__dropdownDemo.setScene('settings')`); await sleep(250)
await ev(`document.querySelector('#sSwReminder').click()`); await sleep(120)
assert(await ev(`document.querySelector('#sSwNotify').disabled`) === true, 'settings: reminder off disables system notification switch')
assert(await ev(`document.querySelector('#sSwNotify').getAttribute('aria-checked')`) === 'false', 'settings: notify switched off when reminder off')
await ev(`document.querySelector('#sSwReminder').click()`); await sleep(120)
assert(await ev(`document.querySelector('#sSwNotify').disabled`) === false, 'settings: reminder on re-enables notify')
await ev(`document.querySelector('#sSwNotify').click()`); await sleep(100)
assert(await ev(`document.querySelector('#sSwNotify').getAttribute('aria-checked')`) === 'true', 'settings: notify switch toggles')

// 7. versions
await ev(`window.__dropdownDemo.setScene('versions')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('v-doc')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('v-doc', 5)`); await sleep(150)
assert(await ev(`window.__dropdownDemo.value('v-doc')`) === 5, 'versions: choose doc 5')
assert(await ev(`!document.querySelector('#vCompareBtn').hidden`), 'versions: doc5 has 3 versions, compare visible')
await ev(`window.__dropdownDemo.openNoFocus('v-task')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('v-task', 4)`); await sleep(220)
assert(await ev(`window.__dropdownDemo.value('v-doc')`) === 2, 'versions: task W-029 selects doc 2')
assert(await ev(`document.querySelector('#vCompareBtn').hidden`) === true, 'versions: doc2 has 1 version, compare hidden')
// row restore -> overlay
await ev(`document.querySelector('#vRows [data-act="restore"]').click()`); await sleep(250)
assert(await ev(`!document.querySelector('#restoreOverlay').hidden`), 'versions: row restore opens overlay')
await ev(`window.__dropdownDemo.openNoFocus('v-restore-mode')`); await sleep(180)
await ev(`window.__dropdownDemo.choose('v-restore-mode', 'overwrite')`); await sleep(200)
assert(await ev(`!document.querySelector('#restoreWarn').hidden`), 'restore: overwrite shows warning')
assert(await ev(`document.querySelector('#restoreConfirm').classList.contains('danger')`), 'restore: confirm becomes danger')
await ev(`document.querySelector('#restoreCancel').click()`); await sleep(150)
assert(await ev(`document.querySelector('#restoreOverlay').hidden`), 'restore: cancel closes overlay')

// 8. archive
await ev(`window.__dropdownDemo.setScene('archive')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('ar-type')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('ar-type', '制度')`); await sleep(200)
assert((await ev(`document.querySelector('#arCount').textContent`)).includes('1 项'), 'archive: type filter → 1 result')
await ev(`window.__dropdownDemo.clear('ar-type')`); await sleep(150)
assert((await ev(`document.querySelector('#arCount').textContent`)).includes('5 项'), 'archive: clear type → 5 results')
await ev(`document.querySelector('#arQuery').value='zzz'; document.querySelector('#arQuery').dispatchEvent(new Event('input',{bubbles:true}))`); await sleep(150)
assert(await ev(`!document.querySelector('#arEmpty').hidden`), 'archive: empty state shows')
await ev(`document.querySelector('#arQuery').value=''; document.querySelector('#arQuery').dispatchEvent(new Event('input',{bubbles:true}))`); await sleep(150)
await ev(`document.querySelectorAll('#arSort button')[1].click()`); await sleep(150)
assert((await ev(`document.querySelector('#arRows tr .aname').textContent`)).includes('大模型准入与管理指引'), 'archive: asc sort puts earliest first')

// 9. chat + search
await ev(`window.__dropdownDemo.setScene('chatsearch')`); await sleep(250)
await ev(`document.querySelector('#csSend').click()`); await sleep(150)
assert(await ev(`window.__dropdownDemo.select('cs-model').disabled`) === true, 'chat: running disables model select')
assert(await ev(`!document.querySelector('#csRun').hidden`), 'chat: running indicator visible')
await ev(`document.querySelector('#csSend').click()`); await sleep(150)
assert(await ev(`window.__dropdownDemo.select('cs-model').disabled`) === false, 'chat: stop re-enables model')
await ev(`window.__dropdownDemo.openNoFocus('cs-scope')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('cs-scope', 'topics')`); await sleep(180)
assert(await ev(`!document.querySelector('#csScopeRow').hidden`), 'chat: scope topics reveals topic chips')
await ev(`window.__dropdownDemo.openNoFocus('cs-topic')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('cs-topic', 4)`); await sleep(180)
assert(await ev(`document.querySelectorAll('#csResults .sresult').length`) === 3, 'search: topic 制度建设 → 3 results')
await ev(`document.querySelector('#csChips [data-kind="file"]').click()`); await sleep(150)
assert(await ev(`document.querySelectorAll('#csResults .sresult').length`) === 1, 'search: file kind → 1 result')
await ev(`document.querySelector('#csReset').click()`); await sleep(180)
assert(await ev(`document.querySelectorAll('#csResults .sresult').length`) === 5, 'search: reset → 5 results')

// 9b. 额外：Backspace 清除 / 点击外部关闭 / 滚动关闭 / ARIA 属性
await ev(`window.__dropdownDemo.setScene('board')`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('sc-board-priority')`); await sleep(120)
await ev(`window.__dropdownDemo.choose('sc-board-priority', '高')`); await sleep(180)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('4 / 10'), 'board: choose 高 → 4/10')
await ev(`window.__dropdownDemo.select('sc-board-priority').focus()`); await sleep(80)
await ev(`document.querySelector('[data-select="sc-board-priority"] .as-trigger').dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))`); await sleep(180)
assert((await ev(`document.querySelector('#boardCount').textContent`)).includes('10 / 10'), 'keyboard: Backspace clears selection')
await ev(`window.__dropdownDemo.openNoFocus('sc-board-topic')`); await sleep(180)
assert(await ev(`document.querySelector('[data-select="sc-board-topic"] .as-trigger').getAttribute('aria-expanded')`) === 'true', 'aria: trigger aria-expanded=true when open')
const ariaOk = await ev(`(() => { const t = document.querySelector('[data-select="sc-board-topic"] .as-trigger'); const id = t.getAttribute('aria-activedescendant'); const opt = id && document.getElementById(id); return !!opt && opt.getAttribute('role') === 'option' && opt.hasAttribute('aria-selected') && !!document.querySelector('#appSelectPanel .as-list[role="listbox"]') || !!document.querySelector('.as-panel .as-list[role="listbox"]'); })()`)
assert(ariaOk, 'aria: combobox aria-activedescendant → option; listbox role present')
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 70, button: 'left', clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 70, button: 'left', clickCount: 1 })
await sleep(200)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'outside click closes panel')
await ev(`window.__dropdownDemo.openNoFocus('sc-board-topic')`); await sleep(160)
await ev(`document.querySelector('.hero').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`); await sleep(180)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'outside pointerdown closes panel')
await ev(`window.__dropdownDemo.openNoFocus('sc-board-topic')`); await sleep(160)
await ev(`window.scrollBy(0, 30)`); await sleep(260)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'page scroll closes panel')
await ev(`document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0, 2964)`); await sleep(250)
await ev(`window.__dropdownDemo.openNoFocus('sc-board-priority')`); await sleep(160)
await ev(`window.__dropdownDemo.select('sc-board-priority').focus()`); await sleep(80)
await key('End', 'End', 35); await sleep(150)
assert(await ev(`document.querySelector('.as-panel .as-opt.is-active')?.innerText.includes('普通')`), 'keyboard: End moves to last enabled option')
await key('Home', 'Home', 36); await sleep(150)
assert(await ev(`document.querySelector('.as-panel .as-opt.is-active')?.innerText.includes('全部优先级')`), 'keyboard: Home moves to first enabled option')
await key('Escape', 'Escape', 27); await sleep(150)

// 10. keyboard focus / Tab / Esc on lab
await scrollTo('#gallery'); await sleep(200)
await ev(`window.__dropdownDemo.lab('restore')`); await sleep(200)
await ev(`(() => { const host=document.querySelector('#lab-host'); const b=document.createElement('button'); b.id='__kbd_start'; b.textContent='x'; b.style.cssText='position:absolute;left:-9999px;top:0'; host.parentNode.insertBefore(b, host); b.focus(); })()`)
await key('Tab', 'Tab', 9); await sleep(120)
assert(await ev(`document.activeElement === document.querySelector('[data-select="lab"] .as-trigger')`), 'keyboard: Tab moves focus to trigger')
assert(await ev(`document.querySelector('[data-select="lab"] .as-trigger').matches(':focus-visible')`), 'keyboard: trigger gets :focus-visible')
await key('ArrowDown', 'ArrowDown', 40); await sleep(200)
assert(await ev(`window.__dropdownDemo.state().active`) === 'lab', 'keyboard: ArrowDown opens lab')
await key('ArrowDown', 'ArrowDown', 40); await sleep(150)
assert(await ev(`document.querySelector('.as-panel .as-opt.is-active')?.innerText.includes('覆盖当前文件')`), 'keyboard: second ArrowDown active = 覆盖当前文件')
assert(await ev(`document.querySelector('[data-select="lab"] .as-trigger').matches(':focus-visible')`), 'keyboard: trigger keeps focus-visible while open')
await key('Escape', 'Escape', 27); await sleep(180)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'keyboard: Esc closes')
assert(await ev(`document.activeElement === document.querySelector('[data-select="lab"] .as-trigger')`), 'keyboard: Esc returns focus to trigger')

// Tab from search input closes
await ev(`window.__dropdownDemo.lab('topic')`); await sleep(180)
await ev(`window.__dropdownDemo.open('lab')`); await sleep(220)
assert(await ev(`document.activeElement === document.querySelector('.as-panel .as-search-input')`), 'keyboard: search input focused on open')
await key('Tab', 'Tab', 9); await sleep(150)
assert(await ev(`window.__dropdownDemo.state().active`) === null, 'keyboard: Tab from search closes panel')

// 11. 1024 checks
await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: PAGE }); await sleep(1400)
assert((await ev(`document.documentElement.scrollWidth - innerWidth`)) <= 0, '1024: page no horizontal overflow (' + (await ev(`document.documentElement.scrollWidth - innerWidth`)) + ')')
await scrollTo('#appFrame'); await sleep(250)
await ev(`window.__dropdownDemo.setScene('board')`); await sleep(300)
pr = await ev(`window.__dropdownDemo.triggerRect('sc-board-topic')`)
assert(pr && pr.width > 0, '1024: board topic trigger visible')
await ev(`window.__dropdownDemo.openNoFocus('sc-board-topic')`); await sleep(250)
pr = await ev(`window.__dropdownDemo.panelRect()`)
assert(pr && pr.left >= 0 && pr.right <= 1024 && pr.top >= 0 && pr.bottom <= 900, '1024: board filter panel inside viewport (' + JSON.stringify(pr) + ')')
assert((await ev(`document.querySelector('.app-content').scrollWidth - document.querySelector('.app-content').clientWidth`)) <= 1, '1024: board content no horizontal overflow')
await ev(`window.__dropdownDemo.close()`)
await ev(`window.__dropdownDemo.setScene('export')`); await sleep(300)
await ev(`window.__dropdownDemo.openNoFocus('ex-topic')`); await sleep(250)
pr = await ev(`window.__dropdownDemo.panelRect()`)
assert(pr && pr.left >= 0 && pr.right <= 1024 && pr.top >= 0 && pr.bottom <= 900, '1024: export modal panel inside viewport (' + JSON.stringify(pr) + ')')
assert(await ev(`!document.querySelector('.as-panel').closest('.ui-dialog')`), '1024: export panel not clipped by dialog overflow')
const frameClip = await ev(`(() => { const f=document.querySelector('.app-frame').getBoundingClientRect(); const p=document.querySelector('.as-panel').getBoundingClientRect(); return {f:[f.left,f.right], p:[p.left,p.right]}; })()`)
assert(frameClip.p[0] >= 0 && frameClip.p[1] <= 1024, '1024: export panel within viewport bounds ' + JSON.stringify(frameClip))
await ev(`window.__dropdownDemo.close()`)
await ev(`window.__dropdownDemo.setScene('archive')`); await sleep(250)
assert((await ev(`document.querySelector('.app-content').scrollWidth - document.querySelector('.app-content').clientWidth`)) <= 1, '1024: archive content no horizontal overflow')

console.log('\nERRORS:', errors.length ? errors.join('\n') : '(none)')
console.log('\nRESULT:', failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED:\n- ` + failures.join('\n- '))
ws.close(); chrome.kill('SIGTERM'); await sleep(200); try { rmSync(userDir, { recursive: true, force: true }) } catch {}; process.exit(failures.length ? 1 : 0)
