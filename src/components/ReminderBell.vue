<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Reminder, ReminderKind } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useConfigStore } from '@/stores/config'
import { useRemindersStore } from '@/stores/reminders'
import { useTasksStore } from '@/stores/tasks'
import { stampPlusDays } from '@/lib/dates'
import { toast } from '@/components/toast'
import AppIcon from '@/components/AppIcon.vue'

const router = useRouter()
const configStore = useConfigStore()
const reminders = useRemindersStore()
const tasksStore = useTasksStore()

const open = ref(false)
const busyTaskId = ref<number | null>(null)
const rootEl = ref<HTMLElement | null>(null)
let poll: ReturnType<typeof setInterval> | undefined
const notified = new Set<string>()

const enabled = computed(() => configStore.config?.reminderEnabled === true)
const dueSoonDays = computed(() => configStore.config?.dueSoonDays ?? 3)
const count = computed(() => reminders.reminders.length)

const groups = computed(() => {
  const defs: Array<{ kind: ReminderKind; label: string; hint: string }> = [
    { kind: 'overdue', label: '超期', hint: '已过截止日期仍未完成' },
    { kind: 'due_soon', label: '临期', hint: `≤ ${dueSoonDays.value} 天到期` },
    { kind: 'daily', label: '按日', hint: '未到期任务每日提醒' },
  ]
  return defs
    .map((g) => ({ ...g, items: reminders.reminders.filter((r) => r.kind === g.kind) }))
    .filter((g) => g.items.length > 0)
})

function taskInfo(taskId: number): { code: string; title: string } {
  const t = tasksStore.tasks.find((x) => x.id === taskId)
  return { code: t?.code ?? `#${taskId}`, title: t?.title ?? '未知任务' }
}

function kindClass(kind: ReminderKind): string {
  if (kind === 'overdue') return 'urgent'
  if (kind === 'due_soon') return 'high'
  return ''
}

function kindLabel(kind: ReminderKind): string {
  if (kind === 'overdue') return '超期'
  if (kind === 'due_soon') return '临期'
  return '按日'
}

function maybeNotify() {
  const cfg = configStore.config
  if (!cfg?.systemNotifications || !cfg.reminderEnabled) return
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  for (const r of reminders.reminders) {
    const key = `${r.taskId}:${r.kind}`
    if (notified.has(key)) continue
    notified.add(key)
    const info = taskInfo(r.taskId)
    try {
      new Notification(`行迹提醒 · ${info.code} ${info.title}`, {
        body: `${kindLabel(r.kind)}${r.dueAt ? ` · 截止 ${r.dueAt}` : ''}`,
      })
    } catch {
      /* 忽略系统通知失败 */
    }
  }
}

async function refresh() {
  await reminders.fetchReminders()
  maybeNotify()
}

async function loadAll() {
  if (!configStore.config) {
    await configStore.fetchConfig().catch(() => undefined)
  }
  if (tasksStore.tasks.length === 0) {
    await tasksStore.fetchBoard().catch(() => undefined)
  }
  if (enabled.value) await refresh()
}

async function onExternalChange() {
  await configStore.fetchConfig().catch(() => undefined)
  await refresh()
}

function toggle() {
  open.value = !open.value
  if (open.value) void refresh()
}

async function snooze(r: Reminder) {
  if (busyTaskId.value != null) return
  busyTaskId.value = r.taskId
  try {
    await reminders.snooze(r.taskId, stampPlusDays(1))
    toast('已稍后提醒：明天再次提示', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    busyTaskId.value = null
  }
}

async function dismiss(r: Reminder) {
  if (busyTaskId.value != null) return
  busyTaskId.value = r.taskId
  try {
    await reminders.dismiss(r.taskId)
    toast('已忽略本次提醒', 'info')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    busyTaskId.value = null
  }
}

function openTask(r: Reminder) {
  open.value = false
  void router.push({ name: 'task', params: { id: String(r.taskId) } })
}

function openSettings() {
  open.value = false
  void router.push({ name: 'settings' })
}

function onDocMousedown(e: MouseEvent) {
  if (rootEl.value && !rootEl.value.contains(e.target as Node)) open.value = false
}

onMounted(async () => {
  await loadAll()
  window.addEventListener('xingji:reminders-changed', onExternalChange)
  document.addEventListener('mousedown', onDocMousedown)
  poll = setInterval(() => {
    if (enabled.value) void refresh().catch(() => undefined)
  }, 60_000)
})

onUnmounted(() => {
  window.removeEventListener('xingji:reminders-changed', onExternalChange)
  document.removeEventListener('mousedown', onDocMousedown)
  if (poll) clearInterval(poll)
})
</script>

<template>
  <div v-if="enabled" ref="rootEl" class="bellwrap" @keydown.esc="open = false">
    <button
      type="button"
      class="bell"
      aria-label="提醒"
      :aria-expanded="open"
      :title="count > 0 ? `提醒：${count} 项` : '暂无提醒'"
      @click="toggle"
    >
      <AppIcon name="bell" :size="17" class="bellico" />
      <span v-if="count > 0" class="badge">{{ count }}</span>
    </button>

    <div v-if="open" class="bpanel" role="dialog" aria-label="提醒列表">
      <div class="bhead">
        <b>提醒</b>
        <span class="tag" :class="count > 0 ? 'high' : ''">{{ count }} 项</span>
        <small class="muted">按日 / 临期 / 超期</small>
        <div class="spacer"></div>
        <button type="button" class="ghost op" @click="refresh">刷新</button>
      </div>

      <div class="bbody">
        <div v-if="count === 0" class="bempty">
          <b>暂无提醒</b>
          <small class="muted">未到期、临期或超期的活跃任务会在此提示。</small>
        </div>
        <div v-for="g in groups" :key="g.kind" class="bgroup">
          <div class="bgh">
            <span class="tag" :class="kindClass(g.kind)">{{ g.label }}</span>
            <small class="muted">{{ g.hint }} · {{ g.items.length }} 项</small>
          </div>
          <div v-for="r in g.items" :key="`${r.taskId}-${r.kind}`" class="bitem">
            <button
              type="button"
              class="bmain"
              :title="`${taskInfo(r.taskId).code} ${taskInfo(r.taskId).title}`"
              @click="openTask(r)"
            >
              <span class="bcode">{{ taskInfo(r.taskId).code }}</span>
              <span class="btitle">{{ taskInfo(r.taskId).title }}</span>
              <small class="muted">{{ r.dueAt ? `截止 ${r.dueAt}` : '未设截止日期' }}</small>
            </button>
            <div class="bacts">
              <button
                type="button"
                class="ghost op"
                :disabled="busyTaskId === r.taskId"
                @click="snooze(r)"
              >
                稍后提醒
              </button>
              <button
                type="button"
                class="ghost op"
                :disabled="busyTaskId === r.taskId"
                @click="dismiss(r)"
              >
                忽略
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="bfoot">
        <span class="muted">
          系统通知：{{ configStore.config?.systemNotifications ? '已开启' : '未开启' }}
        </span>
        <div class="spacer"></div>
        <button type="button" class="ghost op" @click="openSettings">提醒设置 →</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 提醒铃铛：顶栏浅灰图标按钮 + 白色下拉卡片；无渐变/发光，配色随深海青 token */
.bellwrap {
  position: relative;
}
.bell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: #f5f7f9;
  color: var(--text-muted);
  box-shadow: none;
}
.bell:hover {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.bellico {
  display: block;
  color: currentColor;
}
.badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 9px;
  background: var(--danger);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  display: inline-grid;
  place-items: center;
  border: 2px solid var(--surface);
}
.bpanel {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 430px;
  max-width: 92vw;
  max-height: 520px;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  z-index: 60;
}
.bhead {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 13px;
  border-bottom: 1px solid var(--border-faint);
}
.bhead b {
  color: var(--text-head);
  font-size: 14px;
  font-weight: 600;
}
.bhead .op {
  padding: 3px 8px;
  color: var(--primary);
}
.bbody {
  overflow-y: auto;
  padding: 8px 10px;
  display: grid;
  gap: 10px;
}
.bempty {
  display: grid;
  gap: 4px;
  text-align: center;
  padding: 22px 10px;
  color: var(--text);
}
.bgroup {
  display: grid;
  gap: 5px;
}
.bgh {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 2px;
}
.bitem {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-faint);
  border-radius: 9px;
  padding: 6px 8px;
  background: var(--surface-2);
}
.bmain {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: 6px;
  row-gap: 1px;
  align-items: baseline;
  justify-content: flex-start;
  text-align: left;
  border: none;
  background: transparent;
  padding: 2px;
  color: var(--text);
  box-shadow: none;
}
.bmain:hover {
  background: transparent;
  border-color: transparent;
  color: var(--text);
  box-shadow: none;
}
.bmain:hover .btitle {
  color: var(--primary);
}
.bcode {
  font-size: 11px;
  font-weight: 700;
  color: var(--primary);
}
.btitle {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bmain small {
  grid-column: 1 / -1;
  font-size: 10.5px;
}
.bacts {
  display: flex;
  gap: 2px;
  flex: none;
}
.bacts .op {
  padding: 3px 6px;
  font-size: 11px;
  color: var(--primary);
}
.bacts .op:hover,
.bhead .op:hover,
.bfoot .op:hover {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.bacts .op:disabled {
  opacity: 0.5;
}
.bfoot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  border-top: 1px solid var(--border-faint);
  font-size: 11px;
}
.bfoot .op {
  padding: 3px 8px;
  color: var(--primary);
}
</style>
