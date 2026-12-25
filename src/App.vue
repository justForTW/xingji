<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ConfirmHost from './components/ConfirmHost.vue'
import ToastHost from './components/ToastHost.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import ReminderBell from './components/ReminderBell.vue'
import { client } from './api/client'
import { todayStr, weekdayCn } from './lib/dates'

interface NavItem {
  key: string
  to: string
  icon: string
  label: string
}
interface NavGroup {
  glyph: string
  group: string
  items: NavItem[]
}

const NAV: NavGroup[] = [
  {
    glyph: '◈',
    group: '工作',
    items: [
      { key: 'board', to: '/board', icon: '▤', label: '任务工作台' },
      { key: 'projects', to: '/projects', icon: '▱', label: '工作专题' },
      { key: 'files', to: '/files', icon: '▰', label: '文件中心' },
      { key: 'versions', to: '/versions', icon: '◷', label: '版本中心' },
      { key: 'archive', to: '/archive', icon: '□', label: '成果归档' },
    ],
  },
  {
    glyph: '✦',
    group: '智能能力',
    items: [
      { key: 'chat', to: '/chat', icon: '✦', label: 'AI 对话' },
      { key: 'models', to: '/models', icon: '◇', label: '模型管理' },
      { key: 'summary', to: '/summary', icon: '✎', label: '工作总结' },
    ],
  },
  {
    glyph: '◎',
    group: '辅助',
    items: [
      { key: 'stats', to: '/stats', icon: '▥', label: '工作统计' },
      { key: 'settings', to: '/settings', icon: '⚙', label: '系统设置' },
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

// 顶栏系统状态：文件监听运行指示（读取真实 watch 状态，失败保持在线兜底）
const watchRunning = ref(true)
onMounted(async () => {
  try {
    const ws = await client.get_watch_status()
    watchRunning.value = ws.running
  } catch {
    watchRunning.value = true
  }
})
</script>

<template>
  <div class="app">
    <!-- 环境：淡网格 + 径向暗角 + 单一载入 sweep（静态氛围，无逐卡动画） -->
    <div class="deck-bg" aria-hidden="true"></div>
    <div class="deck-sweep" aria-hidden="true"></div>

    <aside class="side">
      <div class="brand">
        <div class="mark" aria-hidden="true">行</div>
        <div class="brandtext">
          <b>行迹</b>
          <span class="sub">个人工作空间 · 指挥舱</span>
        </div>
      </div>

      <nav class="navwrap" aria-label="主导航">
        <template v-for="g in NAV" :key="g.group">
          <small class="navgroup"><i aria-hidden="true">{{ g.glyph }}</i>{{ g.group }}</small>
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
            <span class="ico" aria-hidden="true">{{ item.icon }}</span>
            <span class="navlabel">{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="local">
        <em><i class="lamp on" aria-hidden="true"></i>本地链路 · 在线</em>
        <small>数据驻留本机 · 只读受控访问</small>
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="crumb">
          个人工作空间<span class="sep" aria-hidden="true">/</span><span class="crumbnow">{{ crumb }}</span>
        </div>
        <div class="topright">
          <div class="sysstat" aria-label="系统状态">
            <span class="statline">
              <i class="lamp" :class="watchRunning ? 'on' : 'off'" aria-hidden="true"></i>监听
              {{ watchRunning ? '运行中' : '未运行' }}
            </span>
            <span class="statline"><i class="lamp on" aria-hidden="true"></i>链路 在线</span>
          </div>
          <GlobalSearch />
          <ReminderBell />
          <span class="stardate" aria-label="星历日期">{{ stardate }}</span>
          <div class="avatar" title="本地工作空间">我</div>
        </div>
      </header>
      <div class="content">
        <RouterView />
      </div>
    </main>
  </div>

  <ToastHost />
  <ConfirmHost />
</template>

<style scoped>
.app {
  position: relative;
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
  min-height: 100vh;
  background: var(--void);
  isolation: isolate;
}

/* —— 环境：淡网格 + 上方/右下径向氛围光 + 暗角（静态，单一记忆点） —— */
.deck-bg {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-image: linear-gradient(var(--grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line) 1px, transparent 1px),
    linear-gradient(var(--grid-line-major) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line-major) 1px, transparent 1px),
    radial-gradient(ellipse 80% 60% at 50% -10%, rgba(45, 212, 191, 0.1), transparent 62%),
    radial-gradient(ellipse 55% 45% at 100% 100%, rgba(139, 124, 246, 0.09), transparent 65%),
    radial-gradient(ellipse 60% 50% at 0% 86%, rgba(56, 189, 248, 0.055), transparent 60%);
  background-size: var(--grid-size) var(--grid-size), var(--grid-size) var(--grid-size),
    calc(var(--grid-size) * 4) calc(var(--grid-size) * 4), calc(var(--grid-size) * 4) calc(var(--grid-size) * 4),
    100% 100%, 100% 100%, 100% 100%;
}
.deck-bg::after {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 120% 90% at 50% 45%, transparent 42%, rgba(4, 7, 15, 0.72) 100%);
}

/* —— 单一载入时刻：一道全息扫描光自上而下扫过（仅应用载入一次） —— */
.deck-sweep {
  position: fixed;
  left: 0;
  right: 0;
  top: 0;
  height: 220px;
  z-index: 3;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    transparent 0%,
    rgba(45, 212, 191, 0.05) 38%,
    rgba(45, 212, 191, 0.16) 49%,
    rgba(94, 234, 212, 0.42) 50%,
    rgba(45, 212, 191, 0.14) 51%,
    rgba(45, 212, 191, 0.04) 64%,
    transparent 100%
  );
  transform: translateY(-240px);
  animation: deck-sweep 1.5s cubic-bezier(0.25, 0.6, 0.2, 1) 0.12s 1 both;
}
@keyframes deck-sweep {
  0% {
    transform: translateY(-240px);
    opacity: 0;
  }
  12% {
    opacity: 1;
  }
  88% {
    opacity: 1;
  }
  100% {
    transform: translateY(105vh);
    opacity: 0;
  }
}

/* —— 指挥舱导航 —— */
.side {
  position: relative;
  z-index: 2;
  background: linear-gradient(180deg, rgba(10, 19, 34, 0.96) 0%, rgba(7, 13, 24, 0.98) 100%);
  border-right: 1px solid var(--border-soft);
  box-shadow: inset -1px 0 0 rgba(45, 212, 191, 0.05), 16px 0 42px rgba(2, 5, 12, 0.4);
  padding: 22px 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 100vh;
}
.side::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(45, 212, 191, 0.55), transparent);
}
.brand {
  display: flex;
  gap: 11px;
  align-items: center;
  margin-bottom: 26px;
  padding: 0 6px;
}
.mark {
  position: relative;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  background: linear-gradient(145deg, var(--holo-bright), var(--holo) 55%, var(--primary-strong));
  color: var(--ink);
  font-weight: 800;
  font-size: 19px;
  border-radius: 9px 2px 9px 2px;
  clip-path: polygon(0 0, calc(100% - 9px) 0, 100% 9px, 100% 100%, 9px 100%, 0 calc(100% - 9px));
  box-shadow: var(--glow-holo-soft);
}
.brandtext b {
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--text-head);
  display: block;
  line-height: 1.2;
}
.brand .sub {
  font-size: 10.5px;
  color: var(--text-faint);
  letter-spacing: 0.02em;
}
.navwrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.navgroup {
  color: var(--text-faint);
  margin: 14px 10px 4px;
  font-size: 11px;
  letter-spacing: 0.04em;
  display: flex;
  align-items: center;
  gap: 6px;
}
.navgroup i {
  font-style: normal;
  color: var(--holo);
  opacity: 0.75;
  font-size: 10px;
}
.nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 9px 11px;
  border-radius: 6px;
  color: var(--nav-text);
  font-size: 13.5px;
  text-decoration: none;
  border: 1px solid transparent;
  transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}
.nav:hover {
  background: var(--holo-tint);
  color: var(--text-head);
}
.nav.active {
  background: linear-gradient(90deg, rgba(45, 212, 191, 0.18), rgba(45, 212, 191, 0.03) 78%);
  border-color: rgba(45, 212, 191, 0.26);
  color: var(--holo-bright);
  font-weight: 600;
  box-shadow: inset 0 0 20px rgba(45, 212, 191, 0.08);
}
.nav.active::before {
  content: '';
  position: absolute;
  left: -1px;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 3px;
  background: var(--holo);
  box-shadow: 0 0 12px 1px var(--nav-active-glow);
}
.ico {
  width: 20px;
  text-align: center;
  font-size: 14px;
  flex: none;
  opacity: 0.9;
}
.nav.active .ico {
  opacity: 1;
  text-shadow: 0 0 12px rgba(45, 212, 191, 0.55);
}
.local {
  margin-top: auto;
  border-top: 1px solid var(--border-soft);
  padding: 16px 8px 0;
}
.local em {
  font-style: normal;
  color: var(--holo-bright);
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 5px;
}
.local small {
  margin: 0;
  color: var(--text-faint);
  font-size: 10.5px;
  line-height: 1.5;
}
.lamp {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-dim);
  flex: none;
}
.lamp.on {
  background: var(--holo);
  box-shadow: 0 0 8px rgba(45, 212, 191, 0.8);
  animation: lamp-pulse 3.2s ease-in-out infinite;
}
.lamp.off {
  background: var(--signal);
  box-shadow: 0 0 8px rgba(245, 165, 36, 0.6);
}
@keyframes lamp-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

/* —— 顶栏 —— */
.main {
  position: relative;
  z-index: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  height: var(--topbar-height);
  background: rgba(7, 11, 22, 0.82);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-soft);
  box-shadow: 0 12px 30px -22px rgba(2, 5, 12, 0.9);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  padding: 0 28px;
}
.topbar::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(45, 212, 191, 0.34) 18%, rgba(45, 212, 191, 0.08) 60%, transparent);
  pointer-events: none;
}
.crumb {
  color: var(--text-muted);
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 0 1 auto;
}
.crumb .sep {
  margin: 0 8px;
  color: var(--text-dim);
}
.crumbnow {
  color: var(--text-head);
  font-weight: 600;
  letter-spacing: 0.01em;
}
.topright {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 0;
  flex: 1 1 auto;
  justify-content: flex-end;
}
.sysstat {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-chip);
  background: rgba(10, 18, 32, 0.7);
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.statline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-data);
  letter-spacing: 0.02em;
}
.stardate {
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
  font-family: var(--font-data);
  letter-spacing: 0.02em;
}
.avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 9px 2px 9px 2px;
  clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px));
  background: linear-gradient(145deg, rgba(45, 212, 191, 0.22), rgba(139, 124, 246, 0.2));
  border: 1px solid var(--border-strong);
  color: var(--holo-bright);
  font-weight: 700;
  font-size: 13px;
}
.content {
  padding: 26px 30px 40px;
  max-width: var(--content-max);
  width: 100%;
  margin: 0 auto;
  position: relative;
  z-index: 1;
}

/* —— 响应式：窄屏收为图标导航轨，顶栏精简 —— */
@media (max-width: 1180px) {
  .sysstat {
    display: none;
  }
}
@media (max-width: 960px) {
  .app {
    grid-template-columns: 68px minmax(0, 1fr);
  }
  .side {
    padding: 16px 9px 12px;
    align-items: center;
  }
  .brand {
    padding: 0;
    margin-bottom: 16px;
  }
  .brandtext,
  .navgroup,
  .navlabel,
  .local {
    display: none;
  }
  .nav {
    justify-content: center;
    padding: 10px;
    width: 100%;
  }
  .nav.active::before {
    top: 10px;
    bottom: 10px;
  }
  .ico {
    width: auto;
    font-size: 16px;
  }
  .stardate {
    display: none;
  }
  .content {
    padding: 18px 18px 30px;
  }
  .topbar {
    padding: 0 16px;
  }
}
@media (max-width: 640px) {
  .crumb {
    display: none;
  }
  .topright {
    justify-content: space-between;
  }
  .content {
    padding: 14px 12px 26px;
  }
}
</style>
