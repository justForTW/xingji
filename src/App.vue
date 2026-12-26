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
  group: string
  items: NavItem[]
}

const NAV: NavGroup[] = [
  {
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
    group: '智能能力',
    items: [
      { key: 'chat', to: '/chat', icon: '✦', label: 'AI 对话' },
      { key: 'models', to: '/models', icon: '◇', label: '模型管理' },
      { key: 'summary', to: '/summary', icon: '✎', label: '工作总结' },
    ],
  },
  {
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
    <!-- 一次载入扫描线（仅应用载入时一次；reduced-motion 关闭） -->
    <div class="scanline" aria-hidden="true"></div>

    <aside class="side">
      <div class="brand">
        <div class="mark" aria-hidden="true">行</div>
        <div class="brandtext">
          <b>行迹</b>
          <span class="sub">个人工作空间 · 控制台</span>
        </div>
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
            <span class="ico" aria-hidden="true">{{ item.icon }}</span>
            <span class="navlabel">{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="local">
        <em><i class="lamp" :class="watchRunning ? 'on' : 'off'" aria-hidden="true"></i>本地链路 · 在线</em>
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
              <i class="lamp pulse" :class="watchRunning ? 'on' : 'off'" aria-hidden="true"></i>监听
              {{ watchRunning ? '运行中' : '未运行' }}
            </span>
            <span class="statline"><i class="lamp on pulse" aria-hidden="true"></i>链路 在线</span>
          </div>
          <GlobalSearch />
          <ReminderBell />
          <span class="stardate" aria-label="日期">{{ stardate }}</span>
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
  background: var(--bg);
  isolation: isolate;
}
/* 环境背景：极淡网格 + 顶部青/靛/紫柔光（保持明亮，绝不深色） */
.app::before {
  content: '';
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(99, 102, 241, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(99, 102, 241, 0.055) 1px, transparent 1px),
    radial-gradient(58% 44% at 50% -12%, rgba(6, 182, 212, 0.16), transparent 70%),
    radial-gradient(42% 38% at 94% -6%, rgba(124, 58, 237, 0.13), transparent 70%),
    radial-gradient(36% 30% at 6% 4%, rgba(99, 102, 241, 0.1), transparent 72%);
  background-size: 42px 42px, 42px 42px, 100% 100%, 100% 100%, 100% 100%;
  background-color: var(--bg);
}
/* 一次载入扫描线 */
.scanline {
  position: fixed;
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  z-index: 90;
  pointer-events: none;
  background: linear-gradient(90deg, transparent, rgba(6, 182, 212, 0.85), rgba(99, 102, 241, 0.95), rgba(124, 58, 237, 0.85), transparent);
  box-shadow: 0 0 18px rgba(99, 102, 241, 0.6), 0 0 36px rgba(6, 182, 212, 0.35);
  animation: scan-sweep 1.5s cubic-bezier(0.3, 0.6, 0.4, 1) 1 both;
}
@keyframes scan-sweep {
  0% {
    transform: translateY(-2vh);
    opacity: 0.95;
  }
  80% {
    opacity: 0.7;
  }
  100% {
    transform: translateY(102vh);
    opacity: 0;
  }
}

/* —— 侧栏（浅底玻璃 + 全息渐变激活胶囊） —— */
.side {
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  background: rgba(246, 248, 250, 0.82);
  -webkit-backdrop-filter: blur(14px) saturate(1.1);
  backdrop-filter: blur(14px) saturate(1.1);
  border-right: 1px solid var(--border);
  padding: 18px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 20;
}
.side::after {
  content: '';
  position: absolute;
  top: 0;
  right: -1px;
  bottom: 0;
  width: 1px;
  background: linear-gradient(180deg, rgba(6, 182, 212, 0.65), rgba(99, 102, 241, 0.45) 45%, rgba(124, 58, 237, 0.55), transparent);
  opacity: 0.65;
  pointer-events: none;
}
.brand {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 16px;
  padding: 2px 8px 13px;
  border-bottom: 1px solid var(--border-faint);
}
.mark {
  position: relative;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  background: var(--holo-grad);
  color: #ffffff;
  font-weight: 800;
  font-size: 17px;
  border-radius: 10px;
  box-shadow: 0 6px 18px rgba(79, 70, 229, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.35);
}
.mark::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background:
    linear-gradient(90deg, rgba(255, 255, 255, 0.75), transparent) 4px 4px / 7px 1.5px no-repeat,
    linear-gradient(180deg, rgba(255, 255, 255, 0.75), transparent) 4px 4px / 1.5px 7px no-repeat;
  opacity: 0.8;
}
.brandtext b {
  font-size: 18px;
  font-weight: 800;
  letter-spacing: -0.02em;
  display: block;
  line-height: 1.25;
  background: var(--holo-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  -webkit-text-fill-color: transparent;
}
.brand .sub {
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.01em;
}
.navwrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.navgroup {
  color: var(--text-muted);
  margin: 14px 10px 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 11px;
  border-radius: 8px;
  color: var(--text-strong);
  font-size: 14px;
  text-decoration: none;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease,
    box-shadow var(--dur-base) ease, transform var(--dur-base) ease;
}
.nav:hover {
  background: var(--holo-tint);
  color: var(--holo-emphasis);
  text-decoration: none;
}
.nav.active {
  background: var(--holo-grad);
  color: #ffffff;
  font-weight: 700;
  box-shadow: 0 6px 18px rgba(79, 70, 229, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
.nav.active:hover {
  color: #ffffff;
}
.nav:focus-visible {
  box-shadow: 0 0 0 4px var(--holo-ring), 0 6px 18px rgba(79, 70, 229, 0.32);
}
.nav.active::before {
  content: '';
  position: absolute;
  left: 7px;
  top: 50%;
  width: 3px;
  height: 14px;
  margin-top: -7px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 8px rgba(255, 255, 255, 0.8);
}
.nav.active .ico {
  opacity: 1;
}
.nav.active .navlabel {
  padding-left: 6px;
}
.ico {
  width: 18px;
  text-align: center;
  font-size: 14px;
  flex: none;
  opacity: 0.82;
}
.local {
  margin-top: auto;
  border-top: 1px solid var(--border-faint);
  padding: 14px 10px 0;
}
.local em {
  font-style: normal;
  color: var(--success-emphasis);
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 4px;
}
.local small {
  margin: 0;
  color: var(--text-muted);
  font-size: 11px;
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
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.16);
}
.lamp.off {
  background: var(--warning);
  box-shadow: 0 0 0 2px rgba(154, 103, 0, 0.14);
}
.lamp.pulse {
  animation: lamp-pulse 2.6s ease-in-out infinite;
}
@keyframes lamp-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.16), 0 0 0 rgba(16, 185, 129, 0);
  }
  50% {
    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2), 0 0 10px rgba(16, 185, 129, 0.55);
  }
}

/* —— 顶栏：玻璃白底 + 全息渐变下边线 + 状态灯 —— */
.main {
  position: relative;
  z-index: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: transparent;
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  height: var(--topbar-height);
  background: rgba(255, 255, 255, 0.8);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  backdrop-filter: blur(16px) saturate(1.2);
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  padding: 0 32px;
}
.topbar::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1px;
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.7), rgba(99, 102, 241, 0.6) 45%, rgba(124, 58, 237, 0.55) 70%, transparent);
  opacity: 0.7;
  pointer-events: none;
}
.crumb {
  color: var(--text-muted);
  font-size: 13.5px;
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
  font-weight: 700;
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
  padding: 5px 11px;
  border: 1px solid var(--holo-border);
  border-radius: 8px;
  background: linear-gradient(120deg, rgba(236, 254, 255, 0.9), rgba(238, 242, 255, 0.9));
  font-size: 11.5px;
  color: #3730a3;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.statline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.stardate {
  color: var(--text-muted);
  font-size: 12.5px;
  white-space: nowrap;
}
.avatar {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 50%;
  background: var(--holo-grad);
  color: #ffffff;
  font-weight: 700;
  font-size: 13px;
  box-shadow: 0 4px 12px rgba(79, 70, 229, 0.3);
}
.content {
  padding: 30px 34px 48px;
  max-width: var(--content-max);
  width: 100%;
  margin: 0 auto;
  animation: content-in 0.22s ease both;
}
@keyframes content-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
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
    padding: 14px 9px 12px;
    align-items: center;
  }
  .brand {
    padding: 0 0 10px;
    margin-bottom: 12px;
    justify-content: center;
    width: 100%;
  }
  .brandtext,
  .navgroup,
  .navlabel,
  .local {
    display: none;
  }
  .nav {
    justify-content: center;
    padding: 9px;
    width: 100%;
  }
  .nav.active .navlabel {
    display: none;
  }
  .nav.active::before {
    display: none;
  }
  .ico {
    width: auto;
    font-size: 15px;
  }
  .stardate {
    display: none;
  }
  .content {
    padding: 18px 18px 32px;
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
