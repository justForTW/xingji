import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type { Activity, ActivityKind } from '@/api/types'

export const useActivitiesStore = defineStore('activities', () => {
  const items = ref<Activity[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchList(taskId: number) {
    loading.value = true
    error.value = null
    try {
      items.value = await client.list_activity(taskId)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function add(taskId: number, kind: ActivityKind, content: string) {
    const a = await client.add_activity({ taskId, kind, content })
    await fetchList(taskId)
    return a
  }

  async function correct(taskId: number, id: number, content: string) {
    const a = await client.correct_activity({ id, content })
    await fetchList(taskId)
    return a
  }

  return { items, loading, error, fetchList, add, correct }
})