import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client } from '@/api/client'
import type { Reminder } from '@/api/types'

/** S5：提醒（FR-09）—— 顶栏铃铛与 SettingsPage 开关共用。 */
export const useRemindersStore = defineStore('reminders', () => {
  const reminders = ref<Reminder[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchReminders() {
    loading.value = true
    error.value = null
    try {
      reminders.value = await client.list_reminders()
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      reminders.value = []
    } finally {
      loading.value = false
    }
  }

  async function snooze(taskId: number, until: string) {
    await client.snooze_reminder(taskId, until)
    await fetchReminders()
  }

  async function dismiss(taskId: number) {
    await client.dismiss_reminder(taskId)
    await fetchReminders()
  }

  return { reminders, loading, error, fetchReminders, snooze, dismiss }
})
