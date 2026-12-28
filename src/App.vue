<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ConfirmHost from './components/ConfirmHost.vue'
import ToastHost from './components/ToastHost.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import GlobalAiSidebar from './components/GlobalAiSidebar.vue'
import ReminderBell from './components/ReminderBell.vue'
import StatusIsland from './components/StatusIsland.vue'
import AppIcon, { type AppIconName } from './components/AppIcon.vue'
import { todayStr, weekdayCn } from './lib/dates'

interface NavItem {
  key: string
  to: string
  icon: AppIconName
  label: string
}
interface NavGroup {
  group: string
  items: NavItem[]
}

// 深海青 · 极简科技外壳。低频入口（工作专题 / 成果归档 / 模型管理）仍保留在侧栏，不藏进设置。
const NAV: NavGroup[] = [
  {
    group: '工作空间',
    items: [
      { key: 'board', to: '/board', icon: 'board', label: '任务工作台' },
      { key: 'files', to: '/files', icon: 'files', label: '文件中心' },
      { key: 'versions', to: '/versions', icon: 'versions', label: '版本中心' },
      { key: 'timeline', to: '/timeline', icon: 'timeline', label: '工作轨迹' },
      { key: 'projects', to: '/projects', icon: 'projects', label: '工作专题' },
      { key: 'archive', to: '/archive', icon: 'archive', label: '成果归档' },
    ],
  },
  {
    group: '智能助手',
    items: [
      { key: 'chat', to: '/chat', icon: 'sparkles', label: 'AI 对话' },
      { key: 'summary', to: '/summary', icon: 'summary', label: '工作总结' },
      { key: 'models', to: '/models', icon: 'models', label: '模型管理' },
    ],
  },
  {
    group: '辅助',
    items: [
      { key: 'stats', to: '/stats', icon: 'stats', label: '工作统计' },
      { key: 'settings', to: '/settings', icon: 'settings', label: '系统设置' },
    ],
  },
]

const route = useRoute()
const activeNav = computed(() => (route.meta.nav as string | undefined) ?? 'board')
const crumb = computed(() => (route.meta.title as string | undefined) ?? '任务工作台')
const stardate = computed(() => {
  const d = todayStr()
  return `${d}　${weekdayCn(d)}`
})

// 顶栏系统状态：监听运行指示（状态读取/轮询在 StatusIsland，组件通过 update:running 回传；
// 侧栏底部「本地链路」灯沿用同一状态，读取失败保持在线兜底）
const watchRunning = ref(true)

// 全局 AI 侧边栏：由顶栏「行迹 AI」按钮切换；关闭后把焦点还给入口按钮。
const aiOpen = ref(false)
const aiBtn = ref<HTMLButtonElement | null>(null)
watch(aiOpen, (open, was) => {
  if (!open && was) void nextTick(() => aiBtn.value?.focus())
})

// 就地唤起：业务页面通过 openAiSidebar() 派发 window `xingji:ai-open`（detail.prompt 可空）。
// 在 setup 期注册，避免页面 onMounted 早于 App 的 onMounted 派发时漏事件；卸载时清理。
// detail.prompt 非空时转交 `xingji:ai-prompt` 预填（openAiSidebar 也会单独派发，幂等；不自动发送）。
function onAiOpen(event: Event) {
  aiOpen.value = true
  const detail = (event as CustomEvent<{ prompt?: unknown } | null | undefined>).detail
  const prompt = typeof detail?.prompt === 'string' ? detail.prompt : ''
  if (prompt.trim() !== '') {
    window.dispatchEvent(new CustomEvent('xingji:ai-prompt', { detail: { text: prompt } }))
  }
}
if (typeof window !== 'undefined') window.addEventListener('xingji:ai-open', onAiOpen)
onUnmounted(() => {
  if (typeof window !== 'undefined') window.removeEventListener('xingji:ai-open', onAiOpen)
})

// 侧栏底部装饰波纹：极细、低对比的轨迹线（纯装饰，不参与布局/交互）
const waves = Array.from({ length: 16 }, (_, i) => ({
  d: `M-20 ${78 + i * 5} C60 ${222 - i * 6} 130 ${-45 + i * 9} 234 ${62 + i * 6}`,
  o: i === 4 ? 0.5 : 0.12,
}))
</script>

<template>
  <div class="app">
    <aside class="side">
      <div class="brand">
        <!-- 行迹 logo：轨迹 + 完成勾（原型 SVG；青绿轨迹 / 亮勾 / 圆点） -->
        <svg class="mark" viewBox="0 0 42 42" fill="none" aria-hidden="true" focusable="false">
          <path d="M3 27 16 6l12 1-13 21 9 8z" fill="#40cbb7" />
          <path d="M8 23 19 34 39 5" stroke="#dcfff8" stroke-width="5" stroke-linejoin="round" />
          <circle cx="36" cy="8" r="5" fill="#61ead1" stroke="#112a38" />
        </svg>
        <span class="brandname">行迹</span>
        <i class="branden" lang="en">XINGJI</i>
      </div>

      <nav class="navwrap" aria-label="主导航">
        <template v-for="g in NAV" :key="g.group">
          <small class="navgroup">{{ g.group }}</small>
          <RouterLink
            v-for="item in g.items"
            :key="item.key"
            :to="item.to"
            class="nav"
            :class="{ active: activeNav === item.key }"
            :title="item.label"
            :aria-label="item.label"
            :aria-current="activeNav === item.key ? 'page' : undefined"
          >
            <span class="ico" aria-hidden="true"><AppIcon :name="item.icon" :size="18" /></span>
            <span class="navlabel">{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="side-art" aria-hidden="true">
        <svg viewBox="0 0 214 160" fill="none" focusable="false">
          <path
            v-for="(w, i) in waves"
            :key="i"
            :d="w.d"
            stroke="#59e8d5"
            :stroke-opacity="w.o"
            stroke-width=".8"
          />
          <circle cx="148" cy="62" r="4" fill="#78e4d7" />
        </svg>
      </div>

      <div class="side-foot">
        <div class="avatar" aria-hidden="true">我</div>
        <div class="foottext">
          <b>个人工作空间</b>
          <small class="local">
            <i class="lamp" :class="watchRunning ? 'on' : 'off'" aria-hidden="true"></i>本地链路 ·
            {{ watchRunning ? '在线' : '离线' }}
          </small>
          <small class="footsub">数据驻留本机 · 只读受控访问</small>
        </div>
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="crumb">
          个人工作空间<span class="sep" aria-hidden="true">/</span><span class="crumbnow">{{ crumb }}</span>
        </div>
        <div class="topright">
          <StatusIsland :running="watchRunning" @update:running="watchRunning = $event" />
          <GlobalSearch />
          <ReminderBell />
          <span class="stardate" aria-label="日期">{{ stardate }}</span>
          <button
            ref="aiBtn"
            type="button"
            class="aibtn"
            :class="{ on: aiOpen }"
            aria-label="行迹 AI"
            aria-controls="global-ai-sidebar"
            :aria-expanded="aiOpen"
            :title="aiOpen ? '收起源迹 AI' : '打开行迹 AI'"
            @click="aiOpen = !aiOpen"
          >
            <AppIcon name="sparkles" :size="15" />
            <span class="ailabel">行迹 AI</span>
          </button>
          <div class="avatar topavatar" title="本地工作空间">我</div>
        </div>
      </header>
      <div class="content">
        <RouterView />
      </div>
    </main>
  </div>

  <GlobalAiSidebar :open="aiOpen" @update:open="aiOpen = $event" />
  <ToastHost />
  <ConfirmHost />
</template>

<style scoped>
/* ============================================================================
   深海青 × 极简科技：深色侧栏 #112A38（214 / 折叠 74）+ 白色顶栏 66 + 白底工作区。
   无背景网格、无扫描线、无渐变、无彩色光晕；仅 1px 细边框 + 极轻扁平阴影。
   ============================================================================ */
.app {
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
  min-height: 100vh;
  background: var(--bg);
  isolation: isolate;
}

/* —— 侧栏：纯色深海青，sticky 全高 —— */
.side {
  position: sticky;
  top: 0;
  z-index: 20;
  height: 100vh;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 23px var(--sidebar-pad-x) 15px;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--sidebar-bg);
  color: var(--sidebar-text);
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
}
.side::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.16);
  border: 2px solid transparent;
  background-clip: padding-box;
}
.side::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.26);
  border: 2px solid transparent;
  background-clip: padding-box;
}

/* 品牌：轨迹 + 完成勾 logo，行迹 / XINGJI */
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px 14px;
  flex: none;
}
.mark {
  width: 36px;
  height: 39px;
  flex: none;
  display: block;
}
.brandname {
  color: var(--sidebar-text-bright);
  font-size: 23px;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.branden {
  margin: 8px 0 0 1px;
  color: #8eb3bf;
  font: 600 10px/1 Inter, Arial, sans-serif;
  font-style: normal;
  letter-spacing: 1.5px;
}

/* 导航：分组标签 + 线性 SVG 图标 + 激活左 3px 亮青条 */
.navwrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: none;
}
.navgroup {
  display: block;
  margin: 22px 14px 8px;
  color: var(--sidebar-text-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 1.5px;
  white-space: nowrap;
}
.navgroup:first-child {
  margin-top: 6px;
}
.nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: 13px;
  min-height: 42px;
  padding: 0 14px;
  border-radius: 8px;
  color: var(--sidebar-text);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.4;
  text-decoration: none;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease;
}
.nav:hover {
  background: var(--sidebar-hover-bg);
  color: var(--sidebar-active-text);
  text-decoration: none;
}
.nav.active,
.nav.active:hover {
  background: var(--sidebar-active-bg);
  color: var(--sidebar-active-text);
  font-weight: 600;
}
.nav.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 18px;
  margin-top: -9px;
  border-radius: 3px;
  background: var(--sidebar-accent);
}
.nav:focus-visible {
  outline: 2px solid var(--sidebar-accent);
  outline-offset: -2px;
  border-radius: 8px;
}
.ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex: none;
}
.ico :deep(.app-icon) {
  display: block;
}
.navlabel {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 底部装饰波纹 + 本地链路 / 头像 */
.side-art {
  flex: 0 1 160px;
  min-height: 12px;
  margin: auto -15px 0;
  padding-top: 24px;
  overflow: hidden;
}
.side-art svg {
  display: block;
  width: 100%;
  height: auto;
}
.side-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  margin-top: 8px;
  padding: 16px 6px 4px;
  border-top: 1px solid var(--sidebar-border);
}
.side-foot .avatar {
  width: 35px;
  height: 35px;
  font-size: 14px;
}
.foottext {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.foottext b {
  color: var(--sidebar-text-bright);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  white-space: nowrap;
}
.foottext small {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--sidebar-text-muted);
  white-space: nowrap;
}
.foottext .local {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #a8d9d2;
  font-size: 11px;
}
.lamp {
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--sidebar-text-muted);
}
.lamp.on {
  background: var(--sidebar-accent);
  box-shadow: 0 0 0 2px rgba(99, 223, 203, 0.16);
}
.lamp.off {
  background: var(--status-review);
  box-shadow: 0 0 0 2px rgba(212, 152, 49, 0.16);
}

/* —— 主区 / 顶栏：白底 66px，细边框，无渐变无扫描线 —— */
.main {
  position: relative;
  z-index: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  height: var(--topbar-height);
  padding: 0 var(--page-pad-x);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  flex: none;
}
.crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 1 auto;
  min-width: 0;
  color: var(--text-muted);
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crumb .sep {
  color: var(--text-dim);
}
.crumbnow {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-head);
  font-weight: 600;
}
.topright {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
}
.stardate {
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
}
/* 顶栏「行迹 AI」入口：细边浅青胶囊按钮；展开时深青填充（与侧边栏同源） */
.aibtn {
  flex: none;
  height: 36px;
  padding: 0 11px;
  gap: 6px;
  border: 1px solid #cbe7e2;
  border-radius: 8px;
  background: var(--primary-softer);
  color: var(--primary-strong);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  box-shadow: none;
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease,
    color var(--dur-base) ease;
}
.aibtn:hover {
  background: var(--primary-soft);
  border-color: #9ed4cb;
  color: var(--primary-hover);
  box-shadow: none;
}
.aibtn:active {
  transform: none;
}
.aibtn.on,
.aibtn.on:hover {
  background: var(--primary);
  border-color: var(--primary);
  color: #ffffff;
}
.aibtn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.aibtn :deep(.app-icon) {
  color: currentColor;
}
.avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #b3eadb;
  color: #155a53;
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
}

/* 内容区：白底；左右 32（≤1024 20，≤790 15）；不加 transform，避免影响 fixed 弹窗/FAB */
.content {
  width: 100%;
  max-width: var(--content-max);
  min-width: 0;
  margin: 0 auto;
  padding: var(--page-pad-y) var(--page-pad-x) 48px;
}

/* —— ≤1190：侧栏折叠 74px，仅图标；隐藏所有文字/分组/装饰/底部文案 —— */
@media (max-width: 1190px) {
  .app {
    grid-template-columns: var(--sidebar-width-collapsed) minmax(0, 1fr);
  }
  .side {
    align-items: center;
    padding: 18px 10px 14px;
  }
  .brand {
    justify-content: center;
    width: 100%;
    padding: 0 0 12px;
  }
  .mark {
    width: 33px;
    height: 36px;
  }
  .brandname,
  .branden,
  .navgroup,
  .navlabel,
  .side-art,
  .foottext {
    display: none;
  }
  .navwrap {
    width: 100%;
    gap: 4px;
  }
  .nav {
    justify-content: center;
    gap: 0;
    width: 100%;
    padding: 0;
    margin: 0;
  }
  .nav.active::before {
    left: 0;
  }
  .side-foot {
    justify-content: center;
    width: 100%;
    margin-top: auto;
    padding: 14px 0 4px;
  }
}

/* —— ≤1024：页面左右边距 20 —— */
@media (max-width: 1024px) {
  .topbar {
    padding-left: var(--page-pad-x-sm);
    padding-right: var(--page-pad-x-sm);
  }
  .content {
    padding-left: var(--page-pad-x-sm);
    padding-right: var(--page-pad-x-sm);
  }
}

/* 顶栏空间不足时先收起日期（状态岛自身在 ≤1180 隐藏） */
@media (max-width: 960px) {
  .stardate {
    display: none;
  }
}

/* —— ≤790：侧栏 → 底部横向导航条（可横向滚动）；顶栏只留搜索/提醒/头像 —— */
@media (max-width: 790px) {
  .app {
    grid-template-columns: minmax(0, 1fr);
  }
  .side {
    position: fixed;
    inset: auto 0 0 0;
    top: auto;
    z-index: 60;
    width: 100%;
    height: auto;
    min-height: 60px;
    flex-direction: row;
    align-items: stretch;
    padding: 4px 6px calc(4px + env(safe-area-inset-bottom, 0px));
    overflow: visible;
    border-top: 1px solid var(--sidebar-border);
  }
  .brand,
  .side-art,
  .side-foot {
    display: none;
  }
  .navwrap {
    flex-direction: row;
    align-items: stretch;
    flex: 1 1 auto;
    width: 100%;
    gap: 2px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .navwrap::-webkit-scrollbar {
    display: none;
  }
  .nav {
    flex: 0 0 auto;
    width: auto;
    flex-direction: column;
    justify-content: center;
    gap: 3px;
    min-width: 62px;
    min-height: 50px;
    padding: 5px 8px;
    margin: 0;
  }
  .navlabel {
    display: block;
    max-width: 64px;
    font-size: 10px;
    line-height: 1.2;
  }
  .nav.active::before {
    left: 12px;
    right: 12px;
    top: 0;
    width: auto;
    height: 3px;
    margin: 0;
    border-radius: 0 0 3px 3px;
  }
  .ico {
    width: 18px;
    height: 18px;
  }
  .main {
    padding-bottom: 60px;
  }
  .topbar {
    padding: 0 15px;
    gap: 10px;
  }
  .crumb,
  .stardate {
    display: none;
  }
  .topright {
    gap: 8px;
  }
  .aibtn {
    height: 36px;
    padding: 0 9px;
  }
  .content {
    padding: 18px 15px 32px;
  }
}

/* 手机窄屏：顶栏只留 sparkles 图标，给搜索框让出空间；仍保留 aria-label="行迹 AI" 与开关能力 */
@media (max-width: 560px) {
  .aibtn {
    width: 36px;
    padding: 0;
  }
  .ailabel {
    display: none;
  }
}
</style>
