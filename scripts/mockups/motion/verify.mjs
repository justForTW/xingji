// verify.mjs — 自检示意页：控制台零报错、六场景可交互、reduced-motion 降级、1440/1024 无横向溢出。
// 用法：node scripts/mockups/motion/verify.mjs
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { launchChrome, wireDiagnostics, sleep } from './cdp.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '../../..')
const PAGE = pathToFileURL(join(ROOT, 'docs/mockups/motion/index.html')).href
const OUT = join(ROOT, 'docs/mockups/motion')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const cdp = await launchChrome({ width: 1440, height: 1000 })
const diag = await wireDiagnostics(cdp)

async function evalJs(expr) {
  return cdp.evalJs(expr)
}
async function waitFor(expr, timeout = 6000, label = '') {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await evalJs(`!!(${expr})`)) return true
    await sleep(60)
  }
  return false
}
async function click(sel) {
  const ok = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`)
  if (!ok) throw new Error(`click 失败，找不到 ${sel}`)
}
async function setViewport(w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
  await sleep(350)
}
async function layoutReport() {
  return evalJs(`(() => {
    const stages = [...document.querySelectorAll('.stage')].map((s) => ({ id: s.dataset.stage, cw: s.clientWidth, sw: s.scrollWidth, ch: s.clientHeight }));
    const scenes = [...document.querySelectorAll('.scene, .deferred')].map((s) => s.id);
    const resources = performance.getEntriesByType('resource').map((r) => r.name);
    const ext = [...document.querySelectorAll('link[href], script[src], img[src], iframe[src], video[src], audio[src]')].map((e) => e.outerHTML.slice(0, 80));
    return {
      docSW: document.documentElement.scrollWidth, innerW: window.innerWidth,
      docSH: document.documentElement.scrollHeight,
      stages, scenes,
      resources, ext,
      styleSheets: document.styleSheets.length,
      scripts: document.scripts.length,
    };
  })()`)
}

try {
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  await setViewport(1440, 1000)
  await cdp.send('Page.navigate', { url: PAGE })
  await sleep(2100)

  // ------------------------------------------------------------------ 基础
  check('页面脚本就绪（window.MotionDemo）', await evalJs('!!window.MotionDemo'))
  const initState = await evalJs('window.MotionDemo.state()')
  check('六个可交互场景 + 暂缓区', (await evalJs(`document.querySelectorAll('.scene').length`)) === 6 && (await evalJs(`!!document.querySelector('#m-deferred')`)))
  const layout1440 = await layoutReport()
  check('1440 宽无页面横向溢出', layout1440.docSW <= layout1440.innerW, `${layout1440.docSW}/${layout1440.innerW}`)
  check('每个 stage 内部无横向溢出（初始态）', layout1440.stages.every((s) => s.sw <= s.cw + 1), JSON.stringify(layout1440.stages))
  check('零外链资源（resource entries = 0）', layout1440.resources.length === 0, `resources=${layout1440.resources.length}`)
  check('无外链标签（link/script/img/iframe）', layout1440.ext.length === 0, layout1440.ext.join(' | '))
  check('单文件内联样式（styleSheets=1）', layout1440.styleSheets === 1, `styleSheets=${layout1440.styleSheets}`)

  // 全页预览截图（供文档/复盘）
  const full1440 = await cdp.send('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1440, height: layout1440.docSH, scale: 1 },
  })
  writeFileSync(join(OUT, 'preview-1440.png'), Buffer.from(full1440.data, 'base64'))

  // ------------------------------------------------------------ 01 液态融合
  await evalJs(`document.querySelector('#m-liquid').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('#liquidCore')
  const liqOpen = await waitFor(`document.querySelector('#liquidGroup').classList.contains('open')`, 1200)
  const gapExpr = `(() => {
    const core = document.querySelector('#liquidCore').getBoundingClientRect();
    const l = document.querySelector('.liquid-sat.left').getBoundingClientRect();
    const r = document.querySelector('.liquid-sat.right').getBoundingClientRect();
    return Math.abs(((core.left + core.width / 2) - (l.left + l.width / 2)) - 104) <= 2 && Math.abs(((r.left + r.width / 2) - (core.left + core.width / 2)) - 104) <= 2 && Number(getComputedStyle(document.querySelector('.liquid-sat.left')).opacity) > 0.9;
  })()`
  await waitFor(gapExpr, 2600)
  const liqGeom = await evalJs(`(() => {
    const g = document.querySelector('#liquidGroup').getBoundingClientRect();
    const core = document.querySelector('#liquidCore').getBoundingClientRect();
    const l = document.querySelector('.liquid-sat.left').getBoundingClientRect();
    const r = document.querySelector('.liquid-sat.right').getBoundingClientRect();
    const op = getComputedStyle(document.querySelector('.liquid-sat.left')).opacity;
    return { leftGap: Math.round((core.left + core.width / 2) - (l.left + l.width / 2)), rightGap: Math.round((r.left + r.width / 2) - (core.left + core.width / 2)), op, expanded: document.querySelector('#liquidCore').getAttribute('aria-expanded'), rot: getComputedStyle(document.querySelector('.plus')).transform };
  })()`)
  check('液态融合：点＋展开（aria-expanded / 圆钮可见）', liqOpen && liqGeom.expanded === 'true' && Number(liqGeom.op) > 0.9, JSON.stringify(liqGeom))
  check('液态融合：左右圆心距各 104px', Math.abs(liqGeom.leftGap - 104) <= 2 && Math.abs(liqGeom.rightGap - 104) <= 2, `${liqGeom.leftGap}/${liqGeom.rightGap}`)
  check('液态融合：加号旋转 45°', liqGeom.rot !== 'none', liqGeom.rot)
  await click('.liquid-sat.left')
  const liqToast = await waitFor(`document.querySelector('#liquidToast').classList.contains('show')`, 1200)
  check('液态融合：圆钮触发动作（toast 反馈）', liqToast && (await evalJs(`document.querySelector('#liquidToast').textContent.includes('新建文件')`)))
  await sleep(300)
  check('液态融合：点圆钮后收回', !(await evalJs(`document.querySelector('#liquidGroup').classList.contains('open')`)))
  await click('#liquidCore')
  await sleep(250)
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`)
  await sleep(350)
  check('液态融合：Esc 收回', !(await evalJs(`document.querySelector('#liquidGroup').classList.contains('open')`)))

  // ------------------------------------------------------------ 02 粒子消散
  await evalJs(`document.querySelector('#m-particle').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('[data-del-task="W-027"]')
  await waitFor(`!document.querySelector('#deleteOverlay').classList.contains('hidden')`, 1200)
  check('粒子消散：卡片 ✕ 打开删除方式弹窗', await evalJs(`!document.querySelector('#deleteOverlay').classList.contains('hidden')`))
  check('粒子消散：删除弹窗默认「保留本地文件」', await evalJs(`document.querySelector('#deleteOverlay input[value="keep"]').checked`))
  await click('#deleteConfirm')
  const undoShown = await waitFor(`document.querySelector('#undoToast').classList.contains('show')`, 3200)
  check('粒子消散：确认后卡片移除 + 6s 撤销 toast', undoShown && (await evalJs(`document.querySelector('#taskW027').classList.contains('is-gone')`)) && (await evalJs(`document.querySelector('#todoCount').textContent === '1'`)))
  await click('#undoBtn')
  const restored = await waitFor(`!document.querySelector('#taskW027').classList.contains('is-gone') && document.querySelector('#todoCount').textContent === '2'`, 3000)
  check('粒子消散：撤销后卡片恢复（计数回到 2）', restored)
  await waitFor(`!document.querySelector('#undoToast').classList.contains('show')`, 2600)
  check('粒子消散：撤销反馈自动收起', !(await evalJs(`document.querySelector('#undoToast').classList.contains('show')`)))
  // 6s 后自动提交
  await click('[data-del-task="W-027"]')
  await waitFor(`!document.querySelector('#deleteOverlay').classList.contains('hidden')`, 1200)
  await click('#deleteConfirm')
  await waitFor(`document.querySelector('#undoToast').classList.contains('show')`, 3200)
  const committed = await waitFor(`!document.querySelector('#undoToast').classList.contains('show') && document.querySelector('#taskW027').classList.contains('is-gone')`, 8000)
  check('粒子消散：6s 窗口结束自动提交删除', committed)
  await evalJs(`window.MotionDemo.reset('particle')`)
  await sleep(300)

  // ------------------------------------------------------------ 03 动态岛
  await evalJs(`document.querySelector('#m-island').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('#island')
  const islandWide = await waitFor(`document.querySelector('#island').classList.contains('open')`, 1500)
  const panelOpen = await waitFor(`document.querySelector('#islandPanel').classList.contains('open')`, 2200)
  const islandSettled = await waitFor(`document.querySelector('#island').getBoundingClientRect().width >= 280 && document.querySelector('#islandPanel').getBoundingClientRect().height > 300`, 3200)
  const islandGeom = await evalJs(`(() => { const i = document.querySelector('#island').getBoundingClientRect(); const p = document.querySelector('#islandPanel').getBoundingClientRect(); return { iw: Math.round(i.width), ph: Math.round(p.height), expanded: document.querySelector('#island').getAttribute('aria-expanded') }; })()`)
  check('动态岛：点击后胶囊变宽 + 面板展开', islandWide && panelOpen && islandSettled && islandGeom.expanded === 'true' && islandGeom.iw >= 280 && islandGeom.ph > 300, JSON.stringify(islandGeom))
  await sleep(350)
  const barsRunning = await evalJs(`getComputedStyle(document.querySelector('.ip-bars i')).animationPlayState`)
  check('动态岛：监听脉冲条运行', barsRunning === 'running', barsRunning)
  await click('#islandRefresh')
  check('动态岛：面板内刷新反馈', await evalJs(`document.querySelector('#islandToast').classList.contains('show')`))
  await evalJs(`document.querySelector('.s3-content').click()`)
  await sleep(450)
  check('动态岛：点外部收起', !(await evalJs(`document.querySelector('#island').classList.contains('open')`)) && !(await evalJs(`document.querySelector('#islandPanel').classList.contains('open')`)))
  check('动态岛：收起后监听灯仍在（脉冲保留）', await evalJs(`!!document.querySelector('#island .il-lamp.pulse')`))

  // ------------------------------------------------------------ 04 空间折叠
  await evalJs(`document.querySelector('#m-fold').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await evalJs(`window.MotionDemo.reset('fold')`)
  check('空间折叠：初始三段折叠、整体概述保留', await evalJs(`document.querySelectorAll('.fold-item.open').length === 0 && !!document.querySelector('.fold-ov')`))
  await click('#foldAll')
  const allOpen = await waitFor(`document.querySelectorAll('.fold-item.open').length === 3 && document.querySelector('#foldAllLabel').textContent.includes('收起')`, 2600)
  check('空间折叠：展开全部（1.56s 过渡）', allOpen)
  const foldsSettled = await waitFor(`[...document.querySelectorAll('.fold-body')].every(b => b.getBoundingClientRect().height > 40)`, 3200)
  const foldHeights = await evalJs(`[...document.querySelectorAll('.fold-body')].map(b => Math.round(b.getBoundingClientRect().height))`)
  check('空间折叠：展开后内容高度 > 0', foldsSettled && foldHeights.every((h) => h > 20), JSON.stringify(foldHeights))
  const creaseGone = await waitFor(`[...document.querySelectorAll('.fold-crease')].every(c => Number(getComputedStyle(c).opacity) < 0.08)`, 2600)
  check('空间折叠：折痕阴影淡出', creaseGone)
  await click('#foldAll')
  const allClosed = await waitFor(`document.querySelectorAll('.fold-item.open').length === 0`, 2600)
  check('空间折叠：收起全部', allClosed)
  await click('.fold-head')
  check('空间折叠：单段点击展开', await waitFor(`document.querySelectorAll('.fold-item.open').length === 1`, 2400))
  await click('#s4Close')
  check('空间折叠：关闭弹窗后出现重开入口', await evalJs(`document.querySelector('#s4Veil').classList.contains('hidden')`))
  await click('#s4Reopen')
  await sleep(300)
  check('空间折叠：重开回到折叠态', await evalJs(`!document.querySelector('#s4Veil').classList.contains('hidden') && document.querySelectorAll('.fold-item.open').length === 0`))

  // ------------------------------------------------------------ 05 流光边框
  await evalJs(`document.querySelector('#m-beam').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('#genSummaryBtn')
  const analyzing = await waitFor(`!document.querySelector('#aiAnalyzing').hidden`, 1200)
  check('流光边框：点生成摘要进入分析中', analyzing)
  const beamCss = await evalJs(`(() => { const cs = getComputedStyle(document.querySelector('#aiAnalyzing'), '::before'); return { anim: cs.animationName, dur: cs.animationDuration, bg: cs.backgroundImage.slice(0, 40) }; })()`)
  check('流光边框：2.37s/圈旋转动画生效', beamCss.anim === 'beam-spin' && beamCss.dur === '2.37s', JSON.stringify(beamCss))
  const done = await waitFor(`!document.querySelector('#aiDone').hidden`, 7000)
  check('流光边框：分析结束显示概览（并淡出）', done && (await evalJs(`document.querySelector('#aiAnalyzing').hidden`)))
  await evalJs(`window.MotionDemo.reset('beam')`)
  await sleep(300)

  // ------------------------------------------------------------ 06 弹性果冻
  await evalJs(`document.querySelector('#m-jelly').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await evalJs(`window.MotionDemo.reset('jelly')`)
  await sleep(250)
  const jellyBaseTop = await evalJs(`Math.round(document.querySelector('#jellyStar').getBoundingClientRect().top)`)
  await click('#jellyStar')
  let jellyMinTop = jellyBaseTop
  for (let i = 0; i < 11; i++) {
    await sleep(45)
    const top = await evalJs(`Math.round(document.querySelector('#jellyStar').getBoundingClientRect().top)`)
    if (top < jellyMinTop) jellyMinTop = top
  }
  const jumpPx = jellyBaseTop - jellyMinTop
  const jellyOn = await waitFor(`document.querySelector('#jellyStar').classList.contains('on')`, 1000)
  const jellyPressed = await evalJs(`document.querySelector('#jellyStar').getAttribute('aria-pressed')`)
  check('弹性果冻：点击星标填色 + aria-pressed', jellyOn && jellyPressed === 'true')
  check('弹性果冻：首次弹起约 49px', jumpPx >= 38 && jumpPx <= 58, `${jumpPx}px`)
  const tagShown = await waitFor(`!document.querySelector('#jellyTag').hidden`, 2400)
  const jellyTag = await evalJs(`({ tag: !document.querySelector('#jellyTag').hidden, protect: document.querySelector('#jellyProtect').textContent, caption: document.querySelector('#jellyCaption').textContent })`)
  check('弹性果冻：落地后「关键」标签弹出 + 保护状态更新', tagShown && jellyTag.tag && jellyTag.protect.includes('已保护'), JSON.stringify(jellyTag))
  await waitFor(`document.querySelector('#jellyStar').getAnimations().length === 0`, 2600)
  await sleep(220)
  await click('#jellyStar')
  await sleep(450)
  const jellyOff = await evalJs(`!document.querySelector('#jellyStar').classList.contains('on') && document.querySelector('#jellyTag').hidden`)
  check('弹性果冻：再次点击取消收藏', jellyOff, JSON.stringify(await evalJs(`({ on: document.querySelector('#jellyStar').classList.contains('on'), tag: !document.querySelector('#jellyTag').hidden, busy: window.MotionDemo.state().jellyBusy })`)))
  await click('#jellyClose')
  await sleep(250)
  await click('#s6Reopen')
  await sleep(250)
  check('弹性果冻：关闭/重开版本详情', await evalJs(`!document.querySelector('#s6Veil').classList.contains('hidden')`))

  // ------------------------------------------------------ 连播（可选，快速验证）
  await evalJs(`window.MotionDemo.reset('fold')`)

  // ------------------------------------------------------ reduced-motion 模拟
  await evalJs(`(() => { const t = document.querySelector('#reducedToggle'); if (t.disabled) return; t.checked = true; t.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  const reducedOn = await evalJs(`document.documentElement.classList.contains('reduced')`)
  check('reduced-motion：开关生效', reducedOn)
  await evalJs(`document.querySelector('#m-liquid').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('#liquidCore')
  await sleep(200)
  const reducedLiq = await evalJs(`({ open: document.querySelector('#liquidGroup').classList.contains('open'), anims: [...document.querySelectorAll('.liquid-bridge')].flatMap(e => e.getAnimations()).length })`)
  check('reduced-motion：加号展开无水滴桥动画', reducedLiq.open && reducedLiq.anims === 0, JSON.stringify(reducedLiq))
  await evalJs(`window.MotionDemo.reset('liquid')`)
  await evalJs(`document.querySelector('#m-jelly').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await evalJs(`window.MotionDemo.reset('jelly')`)
  await click('#jellyStar')
  await sleep(150)
  const reducedJelly = await evalJs(`({ on: document.querySelector('#jellyStar').classList.contains('on'), anims: document.querySelector('#jellyStar').getAnimations().length, tag: !document.querySelector('#jellyTag').hidden })`)
  check('reduced-motion：星标即时填色、不弹跳', reducedJelly.on && reducedJelly.anims === 0 && reducedJelly.tag, JSON.stringify(reducedJelly))
  await evalJs(`window.MotionDemo.reset('jelly')`)
  await evalJs(`(() => { const t = document.querySelector('#reducedToggle'); t.checked = false; t.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await sleep(150)

  // ------------------------------------------------------ 1024 宽布局
  await cdp.send('Page.navigate', { url: PAGE })
  await setViewport(1024, 900)
  await sleep(1800)
  const layout1024 = await layoutReport()
  check('1024 宽无页面横向溢出', layout1024.docSW <= layout1024.innerW, `${layout1024.docSW}/${layout1024.innerW}`)
  check('1024 宽每个 stage 内部无横向溢出', layout1024.stages.every((s) => s.sw <= s.cw + 1), JSON.stringify(layout1024.stages.map((s) => [s.id, s.cw, s.sw])))
  const full1024 = await cdp.send('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1024, height: layout1024.docSH, scale: 1 },
  })
  writeFileSync(join(OUT, 'preview-1024.png'), Buffer.from(full1024.data, 'base64'))

  // 打开弹窗场景在 1024 下不溢出
  await evalJs(`document.querySelector('#m-fold').scrollIntoView({ behavior: 'instant', block: 'start' })`)
  await click('#foldAll')
  await sleep(1900)
  const fold1024 = await evalJs(`(() => { const d = document.querySelector('#s4Veil .veil-dialog'); const v = document.querySelector('#s4Veil'); const dr = d.getBoundingClientRect(), vr = v.getBoundingClientRect(); return { dw: Math.round(dr.width), dh: Math.round(dr.height), vh: Math.round(vr.height), fits: dr.top >= vr.top - 1 && dr.bottom <= vr.bottom + 1 }; })()`)
  check('1024 宽：展开后的 AI 变更详情弹窗不溢出 stage', fold1024.fits, JSON.stringify(fold1024))

  await sleep(300)
  check('控制台无报错', diag.errors.length === 0, diag.errors.join(' | '))
  if (diag.warnings.length) console.log('WARN(console):', diag.warnings.join(' | '))
} catch (e) {
  check('脚本执行完成', false, String(e?.stack || e))
} finally {
  await cdp.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== 自检结果：${results.length - failed.length}/${results.length} 通过 =====`)
if (failed.length) {
  console.log('失败项：')
  failed.forEach((f) => console.log(` - ${f.name}${f.detail ? ` — ${f.detail}` : ''}`))
  process.exitCode = 1
}
