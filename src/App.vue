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
    <aside class="side">
      <div class="brand">
        <div class="mark" aria-hidden="true">行</div>
        <div class="brandtext">
          <b>行迹</b>
          <span class="sub">个人工作空间</span>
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
              <i class="lamp" :class="watchRunning ? 'on' : 'off'" aria-hidden="true"></i>监听
              {{ watchRunning ? '运行中' : '未运行' }}
            </span>
            <span class="statline"><i class="lamp on" aria-hidden="true"></i>链路 在线</span>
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
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
  min-height: 100vh;
  background: var(--bg);
}

/* —— 侧栏（GitHub 导航风：浅底 + 激活蓝浅底 + 左蓝条 + 蓝字） —— */
.side {
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  background: var(--bg-subtle);
  border-right: 1px solid var(--border);
  padding: 18px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.brand {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 18px;
  padding: 2px 8px 12px;
  border-bottom: 1px solid var(--border-faint);
}
.mark {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  background: var(--primary);
  color: #ffffff;
  font-weight: 700;
  font-size: 17px;
  border-radius: 8px;
}
.brandtext b {
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-head);
  display: block;
  line-height: 1.25;
}
.brand .sub {
  font-size: 11.5px;
  color: var(--text-muted);
}
.navwrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.navgroup {
  color: var(--text-muted);
  margin: 14px 10px 4px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.nav {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  color: var(--text-strong);
  font-size: 14px;
  text-decoration: none;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease;
}
.nav:hover {
  background: var(--nav-hover);
  color: var(--text-head);
  text-decoration: none;
}
.nav.active {
  background: var(--accent-subtle);
  color: #0550ae;
  font-weight: 600;
}
.nav.active::before {
  content: '';
  position: absolute;
  left: -12px;
  top: 5px;
  bottom: 5px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--primary);
}
.ico {
  width: 18px;
  text-align: center;
  font-size: 14px;
  flex: none;
  opacity: 0.85;
}
.nav.active .ico {
  opacity: 1;
}
.local {
  margin-top: auto;
  border-top: 1px solid var(--border-faint);
  padding: 14px 10px 0;
}
.local em {
  font-style: normal;
  color: var(--success);
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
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
  background: var(--success);
}
.lamp.off {
  background: var(--warning);
}

/* —— 顶栏（白底 + 下边框，GitHub 风） —— */
.main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  height: var(--topbar-height);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  padding: 0 32px;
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
  font-weight: 600;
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
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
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
  background: var(--accent-subtle);
  border: 1px solid #b6e3ff;
  color: #0550ae;
  font-weight: 600;
  font-size: 13px;
}
.content {
  padding: 28px 32px 44px;
  max-width: var(--content-max);
  width: 100%;
  margin: 0 auto;
  animation: content-in 0.18s ease both;
}
@keyframes content-in {
  from {
    opacity: 0;
    transform: translateY(3px);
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
  .nav.active::before {
    left: -9px;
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
