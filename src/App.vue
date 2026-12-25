<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import ConfirmHost from './components/ConfirmHost.vue'
import ToastHost from './components/ToastHost.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import ReminderBell from './components/ReminderBell.vue'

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
const today = computed(() =>
  new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }),
)
</script>

<template>
  <div class="app">
    <aside class="side">
      <div class="brand">
        <div class="mark">行</div>
        <div>
          <b>行迹</b>
          <span class="sub">个人工作空间</span>
        </div>
      </div>

      <template v-for="g in NAV" :key="g.group">
        <small>{{ g.group }}</small>
        <RouterLink
          v-for="item in g.items"
          :key="item.key"
          :to="item.to"
          class="nav"
          :class="{ active: activeNav === item.key }"
        >
          <span class="ico">{{ item.icon }}</span>{{ item.label }}
        </RouterLink>
      </template>

      <div class="local">
        <em>● 本地优先</em>
        <small>个人工作台 · S5</small>
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="crumb">个人工作空间　/　<span>{{ crumb }}</span></div>
        <div class="topright">
          <GlobalSearch />
          <ReminderBell />
          <span class="muted">{{ today }}</span>
          <div class="avatar">我</div>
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
}
.side {
  background: var(--nav-bg);
  color: var(--nav-text);
  padding: 26px 17px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.brand {
  display: flex;
  gap: 11px;
  align-items: center;
  margin-bottom: 32px;
  padding: 0 7px;
}
.mark {
  font-size: 21px;
  display: grid;
  place-items: center;
  background: #b9e8d5;
  color: #1c523f;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  font-weight: 800;
}
.brand b {
  font-size: 18px;
  color: #f2faf7;
  display: block;
}
.brand .sub {
  font-size: 11px;
  color: #9bbcb0;
}
.side small {
  color: var(--nav-text-dim);
  margin: 13px 10px 4px;
}
.nav {
  border: 0;
  text-align: left;
  background: transparent;
  color: var(--nav-text);
  display: flex;
  gap: 12px;
  padding: 11px 12px;
  text-decoration: none;
  border-radius: 7px;
  font-size: 14px;
}
.nav:hover,
.nav.active {
  background: var(--nav-hover);
  color: white;
}
.ico {
  width: 20px;
  text-align: center;
}
.local {
  margin-top: auto;
  border-top: 1px solid #3d514a;
  padding: 20px 10px;
  color: #bed3c9;
}
.local em {
  font-style: normal;
  color: #a6e2c1;
  display: block;
  margin-bottom: 4px;
}
.local small {
  margin: 0;
  color: #91afa4;
}
.main {
  min-width: 0;
}
.topbar {
  height: var(--topbar-height);
  background: #fff;
  border-bottom: 1px solid #e3e9e5;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 32px;
}
.crumb {
  color: #74837c;
}
.topright {
  display: flex;
  gap: 12px;
  align-items: center;
}
.avatar {
  display: grid;
  place-items: center;
  background: #dceee6;
  border-radius: 50%;
  width: 35px;
  height: 35px;
  color: #22674f;
  font-weight: 700;
}
.content {
  padding: 27px 32px 35px;
  max-width: 1800px;
  margin: auto;
}
@media (max-width: 1000px) {
  .app {
    grid-template-columns: 188px 1fr;
  }
  .content {
    padding: 20px;
  }
}
</style>