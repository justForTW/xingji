import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    nav?: string
    phase?: string
    desc?: string
  }
}

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/board' },
  {
    path: '/board',
    name: 'board',
    component: () => import('./pages/BoardPage.vue'),
    meta: { title: '任务工作台', nav: 'board' },
  },
  {
    path: '/projects',
    name: 'projects',
    component: () => import('./pages/ProjectsPage.vue'),
    meta: { title: '工作专题', nav: 'projects' },
  },
  {
    path: '/task/:id',
    name: 'task',
    component: () => import('./pages/TaskDetailPage.vue'),
    meta: { title: '任务详情', nav: 'board' },
  },
  {
    path: '/files',
    name: 'files',
    component: () => import('./pages/FilesPage.vue'),
    meta: { title: '文件中心', nav: 'files' },
  },
  {
    path: '/versions',
    name: 'versions',
    component: () => import('./pages/VersionsPage.vue'),
    meta: { title: '版本中心', nav: 'versions' },
  },
  {
    path: '/archive',
    name: 'archive',
    component: () => import('./pages/ArchivePage.vue'),
    meta: { title: '成果归档', nav: 'archive' },
  },
  {
    path: '/timeline',
    name: 'timeline',
    component: () => import('./pages/TimelinePage.vue'),
    meta: { title: '工作轨迹', nav: 'timeline' },
  },
  {
    path: '/chat',
    name: 'chat',
    component: () => import('./pages/ChatPage.vue'),
    meta: { title: 'AI 对话', nav: 'chat' },
  },
  {
    path: '/models',
    name: 'models',
    component: () => import('./pages/ModelsPage.vue'),
    meta: { title: '模型管理', nav: 'models' },
  },
  {
    path: '/summary',
    name: 'summary',
    component: () => import('./pages/SummaryPage.vue'),
    meta: { title: '工作总结', nav: 'summary' },
  },
  {
    path: '/stats',
    name: 'stats',
    component: () => import('./pages/StatsPage.vue'),
    meta: { title: '工作统计', nav: 'stats' },
  },
  {
    path: '/search',
    name: 'search',
    component: () => import('./pages/SearchPage.vue'),
    meta: { title: '搜索结果' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('./pages/SettingsPage.vue'),
    meta: { title: '系统设置', nav: 'settings' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/board' },
]

export default createRouter({
  history: createWebHistory(),
  routes,
})
