// capture.mjs — 用 headless Chrome + CDP screencast 录制 6 个动效场景的帧序列。
// 特点：
//  - Chrome 由本脚本启动并在 finally 中结束（同一次调用内完成启动/录制/退出）。
//  - 录制前切到「采集模式」：只保留目标场景，页面铺满 1040px 视口，避免整页重绘拖慢动画。
//  - 用 Page.startScreencast 连续取帧（约 30–60fps），无需每帧同步截图；帧带到达时间，
//    由 build_gif.py 按目标帧率采样、合并静态帧，并输出 GIF / 关键帧 PNG / 关键帧条。
// 用法：node scripts/mockups/motion/capture.mjs [--only liquid,fold]
import { pathToFileURL } from 'node:url'
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { launchChrome, wireDiagnostics, sleep } from './cdp.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '../../..')
const PAGE = pathToFileURL(join(ROOT, 'docs/mockups/motion/index.html')).href
const FRAMES_DIR = '/tmp/xingji-motion-capture'
const VIEW_W = 1040
const VIEW_H = 900
const DPR = 1.5

const SCENES = [
  {
    id: 'liquid',
    gif: '01-liquid-morph.gif',
    label: '01 · 液态融合 / 文件中心',
    durationMs: 2400,
    holdMs: 650,
    stepMs: 70,
    keyframes: [
      { name: '1-first', label: '首帧 · 收起', t: 70 },
      { name: '2-bridge', label: '中段 · 水滴桥拉细', t: 540 },
      { name: '3-open', label: '中段 · 完全展开', t: 1040 },
      { name: '4-last', label: '末帧 · 收回', t: 2350 },
    ],
  },
  {
    id: 'particle',
    gif: '02-particle-dissolve.gif',
    label: '02 · 粒子消散 / 看板卡片删除 + 6s 撤销',
    durationMs: 5680,
    holdMs: 560,
    stepMs: 70,
    keyframes: [
      { name: '1-first', label: '首帧 · 待删除卡片', t: 80 },
      { name: '2-confirm', label: '删除方式弹窗', t: 900 },
      { name: '3-scatter', label: '中段 · 粒子向右上散开', t: 1700 },
      { name: '4-toast', label: '撤销 toast（6s 倒计时）', t: 2650 },
      { name: '5-gather', label: '中段 · 1.28× 沿原路聚回', t: 3480 },
      { name: '6-last', label: '末帧 · 卡片恢复', t: 5590 },
    ],
  },
  {
    id: 'island',
    gif: '03-dynamic-island.gif',
    label: '03 · 动态岛变形 / 顶栏状态胶囊',
    durationMs: 2800,
    holdMs: 650,
    stepMs: 70,
    keyframes: [
      { name: '1-first', label: '首帧 · 状态胶囊', t: 80 },
      { name: '2-grow', label: '中段 · 变宽 + 面板展开', t: 600 },
      { name: '3-open', label: '中段 · 运行状态面板', t: 1100 },
      { name: '4-last', label: '末帧 · 收起，监听继续', t: 2720 },
    ],
  },
  {
    id: 'fold',
    gif: '04-3d-fold.gif',
    label: '04 · 空间折叠 / AI 变更详情',
    durationMs: 2750,
    holdMs: 650,
    stepMs: 70,
    keyframes: [
      { name: '1-first', label: '首帧 · 三段折叠', t: 120 },
      { name: '2-unfold', label: '中段 · 折痕与透视展开', t: 930 },
      { name: '3-open', label: '中段 · 接近展平，折痕淡出', t: 1320 },
      { name: '4-last', label: '末帧 · 全部展开', t: 2670 },
    ],
  },
  {
    id: 'beam',
    gif: '05-border-beam.gif',
    label: '05 · 流光边框 / AI 变更总结生成中',
    durationMs: 6350,
    holdMs: 650,
    stepMs: 80,
    keyframes: [
      { name: '1-first', label: '首帧 · 未生成', t: 120 },
      { name: '2-beam', label: '中段 · 双光束绕行（2.37s/圈）', t: 2820 },
      { name: '3-fade', label: '中段 · 分析完成淡出', t: 5320 },
      { name: '4-last', label: '末帧 · 概览 + 查看变更', t: 6260 },
    ],
  },
  {
    id: 'jelly',
    gif: '06-jelly-bounce.gif',
    label: '06 · 弹性果冻 / 收藏关键版本星标（候补）',
    durationMs: 2450,
    holdMs: 650,
    stepMs: 70,
    keyframes: [
      { name: '1-first', label: '首帧 · 未收藏', t: 100 },
      { name: '2-peak', label: '中段 · 首次弹起 49px', t: 960 },
      { name: '3-tag', label: '中段 · 关键标签弹出', t: 1460 },
      { name: '4-last', label: '末帧 · 已收藏', t: 2380 },
    ],
  },
]

const onlyArg = process.argv.find((a) => a.startsWith('--only='))
const only = onlyArg ? onlyArg.split('=')[1].split(',') : null
const scenes = only ? SCENES.filter((s) => only.includes(s.id)) : SCENES

rmSync(FRAMES_DIR, { recursive: true, force: true })
mkdirSync(FRAMES_DIR, { recursive: true })

const cdp = await launchChrome({ width: VIEW_W, height: VIEW_H })
const diag = await wireDiagnostics(cdp)
const manifest = { viewW: VIEW_W, viewH: VIEW_H, dpr: DPR, scenes: [] }

let current = null
cdp.on('Page.screencastFrame', (p) => {
  const at = Date.now()
  if (current && current.recording) {
    const file = `frame-${String(current.count++).padStart(4, '0')}.jpg`
    writeFileSync(join(current.dir, file), Buffer.from(p.data, 'base64'))
    current.frames.push({ file, at })
  }
  cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {})
})

async function isolate(id) {
  await cdp.evalJs(`(() => {
    document.documentElement.style.scrollBehavior = 'auto';
    const target = ${JSON.stringify('m-' + id)};
    for (const sc of document.querySelectorAll('.scene')) {
      const on = sc.id === target;
      sc.style.display = on ? 'block' : 'none';
      sc.style.padding = '0'; sc.style.margin = '0'; sc.style.border = '0';
      sc.style.minHeight = '0';
      sc.querySelectorAll('.scene-head, .scene-foot').forEach((el) => { el.style.display = 'none'; });
      const sf = sc.querySelector('.stage-frame');
      if (sf) { sf.style.marginTop = '0'; sf.style.borderRadius = '14px'; }
    }
    for (const sel of ['.hero', '.jump', '.deferred', '.page-foot']) {
      document.querySelectorAll(sel).forEach((el) => { el.style.display = 'none'; });
    }
    const w = document.querySelector('.wrap');
    w.style.maxWidth = 'none'; w.style.width = '100%'; w.style.margin = '0'; w.style.padding = '0';
    const bg = document.querySelector('.bg'); if (bg) bg.style.display = 'none';
    document.body.style.background = '#f4f7fb';
    document.body.style.minHeight = '0';
    const sp = document.querySelector('[data-play="${id}"]'); if (sp) sp.style.display = 'none';
    window.scrollTo(0, 0);
  })()`)
  await sleep(260)
}

async function captureScene(scene) {
  await isolate(scene.id)
  await cdp.evalJs(`window.MotionDemo.reset(${JSON.stringify(scene.id)})`)
  await sleep(420)
  const dir = join(FRAMES_DIR, 'frames', scene.id)
  mkdirSync(dir, { recursive: true })
  current = { recording: true, frames: [], dir, count: 0 }

  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 95,
    maxWidth: Math.round(VIEW_W * DPR),
    maxHeight: Math.round(VIEW_H * DPR),
    everyNthFrame: 1,
  })
  await sleep(520) // 收集触发前的初始帧
  const triggerAt = Date.now()
  await cdp.evalJs(`window.MotionDemo.play(${JSON.stringify(scene.id)}); 0`)
  await sleep(scene.durationMs)
  await sleep(180)
  current.recording = false
  await cdp.send('Page.stopScreencast')
  await sleep(160)

  const clip = await cdp.evalJs(`(() => { const r = document.querySelector('[data-stage="${scene.id}"]').closest('.stage-frame').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`)
  const frames = current.frames.map((f) => ({ file: `frames/${scene.id}/${f.file}`, t: f.at - triggerAt }))
  current = null
  await cdp.evalJs(`window.MotionDemo.reset(${JSON.stringify(scene.id)})`)

  return {
    id: scene.id,
    gif: scene.gif,
    label: scene.label,
    durationMs: scene.durationMs,
    holdMs: scene.holdMs,
    stepMs: scene.stepMs,
    clip,
    keyframes: scene.keyframes,
    frames,
  }
}

try {
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEW_W,
    height: VIEW_H,
    deviceScaleFactor: DPR,
    mobile: false,
  })
  await cdp.send('Page.navigate', { url: PAGE })
  await sleep(2200)
  await cdp.evalJs(`document.documentElement.style.scrollBehavior = 'auto'`)
  const ready = await cdp.evalJs('!!window.MotionDemo')
  if (!ready) throw new Error('页面尚未就绪：window.MotionDemo 不存在')

  for (const scene of scenes) {
    const m = await captureScene(scene)
    manifest.scenes.push(m)
    const files = m.frames.map((f) => join(FRAMES_DIR, f.file))
    for (const f of files) {
      if (!existsSync(f)) throw new Error(`缺帧：${f}`)
    }
    const t0 = Math.round(m.frames[0]?.t ?? 0)
    const t1 = Math.round(m.frames[m.frames.length - 1]?.t ?? 0)
    console.log(`✓ ${scene.id.padEnd(8)} 帧 ${String(m.frames.length).padStart(3)} · t ${t0}→${t1}ms · clip ${Math.round(m.clip.w)}×${Math.round(m.clip.h)}`)
  }

  writeFileSync(join(FRAMES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2))
  console.log(`\n帧序列已写入 ${FRAMES_DIR}（${manifest.scenes.length} 个场景）`)
  if (diag.errors.length) {
    console.error('页面控制台报错：')
    diag.errors.forEach((e) => console.error(' -', e))
    process.exitCode = 1
  } else {
    console.log('页面控制台：0 error；warnings:', diag.warnings.length)
  }
} catch (e) {
  console.error('录制失败：', e)
  process.exitCode = 1
} finally {
  await cdp.close()
}
