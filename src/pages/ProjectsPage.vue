<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Topic } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useTopicsStore } from '@/stores/topics'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppModal from '@/components/AppModal.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppIcon from '@/components/AppIcon.vue'

const router = useRouter()
const topics = useTopicsStore()

const showNew = ref(false)
const form = reactive({ name: '', description: '' })
const formError = ref('')

onMounted(async () => {
  try {
    await topics.fetchList(true)
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
  document.addEventListener('keydown', onDocKeydown)
  document.addEventListener('mousedown', onDocMousedown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('mousedown', onDocMousedown)
})

function openNew() {
  form.name = ''
  form.description = ''
  formError.value = ''
  showNew.value = true
}

async function createTopic() {
  if (!form.name.trim()) {
    formError.value = '请填写专题名称'
    return
  }
  try {
    await topics.create({ name: form.name.trim(), description: form.description.trim() || null })
    showNew.value = false
    toast('专题已创建', 'success')
  } catch (e) {
    formError.value = errorMessage(e)
  }
}

async function archiveTopic(topic: Topic) {
  const yes = await confirm({
    title: '停用专题',
    message: `停用专题「${topic.name}」后，其历史任务与成果保留，仅从工作专题列表中隐藏。`,
    confirmText: '确认停用',
    danger: true,
  })
  if (!yes) return
  try {
    await topics.setArchived(topic.id, true)
    toast('专题已停用', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function restoreTopic(topic: Topic) {
  try {
    await topics.setArchived(topic.id, false)
    toast('专题已恢复', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function viewTasks(topic: Topic) {
  router.push({ name: 'board', query: { query: topic.name } })
}

/* —— 「更多」菜单：与文件中心 / 成果归档一致的浮层（Teleport + role=menu + 键盘可达） —— */
const openMenuId = ref<number | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const menuPos = reactive({ top: 0, left: 0 })
const menuTopic = computed(() => topics.topics.find((t) => t.id === openMenuId.value) ?? null)
const MENU_WIDTH = 168
const MENU_EST_HEIGHT = 48
let lastTrigger: HTMLButtonElement | null = null

function placeMenu(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight || 768 : 768
  menuPos.left = Math.min(Math.max(8, rect.right - MENU_WIDTH), Math.max(8, vw - MENU_WIDTH - 8))
  menuPos.top = rect.bottom + 6
  void nextTick(() => {
    const h = menuEl.value?.offsetHeight || MENU_EST_HEIGHT
    if (rect.bottom + 6 + h > vh - 8) menuPos.top = Math.max(8, rect.top - h - 6)
  })
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
}

function focusMenuItem(index = 0) {
  void nextTick(() => {
    const items = menuItems()
    if (!items.length) return
    items[(index + items.length) % items.length]?.focus()
  })
}

function openMore(topic: Topic, trigger: HTMLButtonElement, focusFirst = false) {
  lastTrigger = trigger
  placeMenu(trigger)
  openMenuId.value = topic.id
  if (focusFirst) focusMenuItem(0)
}

function closeMore(restoreFocus = false) {
  if (openMenuId.value == null) return
  openMenuId.value = null
  if (restoreFocus && lastTrigger) {
    const el = lastTrigger
    void nextTick(() => el.focus())
  }
}

function toggleMore(topic: Topic, e: MouseEvent) {
  if (openMenuId.value === topic.id) {
    closeMore(true)
    return
  }
  openMore(topic, e.currentTarget as HTMLButtonElement, true)
}

function onMoreKeydown(topic: Topic, e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    openMore(topic, e.currentTarget as HTMLButtonElement, true)
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  const items = menuItems()
  const idx = items.findIndex((b) => b === document.activeElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    focusMenuItem(idx + 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    focusMenuItem(idx < 0 ? -1 : idx - 1)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeMore(true)
  } else if (e.key === 'Tab') {
    closeMore()
  }
}

function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && openMenuId.value != null) {
    e.preventDefault()
    closeMore(true)
  }
}

function onDocMousedown(e: MouseEvent) {
  if (openMenuId.value == null) return
  const target = e.target as HTMLElement | null
  if (menuEl.value?.contains(target) || target?.closest?.('.more-trigger')) return
  closeMore()
}

function runMore(action: 'archive') {
  const topic = menuTopic.value
  closeMore()
  if (!topic) return
  if (action === 'archive') void archiveTopic(topic)
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>工作专题</h1>
      <p class="muted countline">
        共 {{ topics.topics.length }} 个进行中的专题<template v-if="topics.archived.length">
          · {{ topics.archived.length }} 个已停用</template>
      </p>
    </div>
    <button class="primary" @click="openNew">
      <AppIcon name="plus" :size="16" />
      <span>新建专题</span>
    </button>
  </div>

  <section class="panel topicpanel">
    <div class="tablewrap">
      <table>
        <thead>
          <tr>
            <th>专题名称</th>
            <th class="numcol">任务数</th>
            <th class="numcol">进行中</th>
            <th class="numcol">已完成</th>
            <th class="opcol">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in topics.topics" :key="t.id">
            <td>
              <b>{{ t.name }}</b>
              <small v-if="t.description" class="desc">{{ t.description }}</small>
            </td>
            <td class="numcol">{{ t.taskCount }}</td>
            <td class="numcol">{{ t.inProgressCount }}</td>
            <td class="numcol">{{ t.doneCount }}</td>
            <td class="ops">
              <button type="button" class="ghost op" @click="viewTasks(t)">查看任务</button>
              <button
                type="button"
                class="ghost iconbtn more-trigger"
                :aria-label="`更多操作：${t.name}`"
                :title="`更多操作：${t.name}`"
                aria-haspopup="menu"
                :aria-expanded="openMenuId === t.id ? 'true' : 'false'"
                :aria-controls="openMenuId === t.id ? `topic-more-menu-${t.id}` : undefined"
                @click="toggleMore(t, $event)"
                @keydown="onMoreKeydown(t, $event)"
              >
                <AppIcon name="more" :size="17" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState v-if="topics.topics.length === 0 && !topics.loading" title="暂无专题" hint="点击右上角「新建专题」开始" />
    </div>

    <details v-if="topics.archived.length > 0" class="archived">
      <summary>
        <AppIcon name="archive" :size="14" />
        <span>已停用</span>
        <span class="acount">{{ topics.archived.length }}</span>
      </summary>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>专题名称</th>
              <th class="numcol">任务数</th>
              <th class="opcol">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in topics.archived" :key="t.id">
              <td><b>{{ t.name }}</b></td>
              <td class="numcol">{{ t.taskCount }}</td>
              <td class="ops">
                <button type="button" class="ghost op" @click="restoreTopic(t)">恢复</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </section>

  <Teleport to="body">
    <div
      v-if="menuTopic"
      :id="`topic-more-menu-${menuTopic.id}`"
      ref="menuEl"
      class="more-menu"
      role="menu"
      :aria-label="`更多操作：${menuTopic.name}`"
      :style="{ top: menuPos.top + 'px', left: menuPos.left + 'px' }"
      @keydown="onMenuKeydown"
      @click.stop
    >
      <button type="button" class="more-item danger" role="menuitem" tabindex="-1" @click="runMore('archive')">
        <AppIcon name="archive" :size="15" />
        <span>停用专题…</span>
      </button>
    </div>
  </Teleport>

  <AppModal :open="showNew" title="新建专题" @close="showNew = false">
    <form class="formgrid" @submit.prevent="createTopic">
      <label class="wide">
        专题名称
        <input v-model="form.name" placeholder="例如：AI 工具建设" />
      </label>
      <label class="wide">
        说明（可选）
        <textarea v-model="form.description" rows="3" placeholder="该专题的长期建设方向"></textarea>
      </label>
      <div v-if="formError" class="wide notice" style="background:var(--danger-subtle); color:var(--danger-emphasis)">
        {{ formError }}
      </div>
    </form>
    <template #actions>
      <button type="button" class="primary" @click="createTopic">创建专题</button>
    </template>
  </AppModal>
</template>

<style scoped>
.heading {
  margin-bottom: 18px;
}
.countline {
  margin: 4px 0 0;
}
.topicpanel {
  overflow: hidden;
}
.tablewrap table td b {
  font-size: 13.5px;
  color: var(--text-head);
}
.tablewrap tbody tr {
  height: 56px;
}
.tablewrap td {
  padding-top: 12px;
  padding-bottom: 12px;
}
.numcol {
  width: 92px;
}
.opcol {
  width: 150px;
  text-align: right;
}
.ops {
  text-align: right;
  white-space: nowrap;
}
.desc {
  display: block;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  margin-top: 3px;
}
.op {
  color: var(--primary);
  padding: 4px 8px;
}
.op:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.iconbtn {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
  vertical-align: middle;
}
.iconbtn:hover,
.iconbtn[aria-expanded='true'] {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.iconbtn:focus-visible,
.op:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.archived {
  border-top: 1px solid var(--border-soft);
  background: var(--surface-2);
}
.archived summary {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 13px 18px;
  cursor: pointer;
  list-style: none;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 600;
  user-select: none;
}
.archived summary::-webkit-details-marker {
  display: none;
}
.archived summary:hover {
  color: var(--primary-strong);
}
.archived summary:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.acount {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border-faint);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
}
.archived .tablewrap {
  border-top: 1px solid var(--border-faint);
}
.archived .tablewrap td b {
  color: var(--text-muted);
  font-weight: 500;
}

/* 「更多」浮层菜单（Teleport 到 body，与文件中心一致） */
.more-menu {
  position: fixed;
  z-index: 60;
  width: 168px;
  padding: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-popover);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.more-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  box-shadow: none;
}
.more-item:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
  box-shadow: none;
}
.more-item:active {
  transform: none;
}
.more-item:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.more-item.danger {
  color: var(--danger-emphasis);
}
.more-item.danger:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
</style>
