import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    nav?: string
    phase?: string
    desc?: string
  }
}

const Placeholder = () => import('./pages/PlaceholderPage.vue')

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
    component: Placeholder,
    meta: { title: '文件中心', nav: 'files', phase: 'S2', desc: '集中查看本地工作材料、文档及归档位置。' },
  },
  {
    path: '/versions',
    name: 'versions',
    component: Placeholder,
    meta: { title: '版本中心', nav: 'versions', phase: 'S2', desc: '追溯文档演变、识别关键稿件并恢复历史内容。' },
  },
  {
    path: '/archive',
    name: 'archive',
    component: Placeholder,
    meta: { title: '成果归档', nav: 'archive', phase: 'S3', desc: '按专题检索已完成任务与正式成果。' },
  },
  {
    path: '/chat',
    name: 'chat',
    component: Placeholder,
    meta: { title: 'AI 对话', nav: 'chat', phase: 'S4', desc: 'DeepSeek Harness 智能体 · 跨目录检索、材料分析、写作辅助。' },
  },
  {
    path: '/models',
    name: 'models',
    component: Placeholder,
    meta: { title: '模型管理', nav: 'models', phase: 'S4', desc: '统一登记模型服务、场景路由与调用监控。' },
  },
  {
    path: '/summary',
    name: 'summary',
    component: Placeholder,
    meta: { title: '工作总结', nav: 'summary', phase: 'S4', desc: '周期 AI 工作总结（周 / 月 / 季度 / 半年 / 年）。' },
  },
  {
    path: '/stats',
    name: 'stats',
    component: Placeholder,
    meta: { title: '工作统计', nav: 'stats', phase: 'S5', desc: '任务与成果的统计看板。' },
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