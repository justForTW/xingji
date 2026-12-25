import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type { AppConfig, SetReminderConfigInput, SetVersionConfigInput } from '@/api/types'

export const useConfigStore = defineStore('config', () => {
  const config = ref<AppConfig | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchConfig() {
    loading.value = true
    error.value = null
    try {
      config.value = await client.get_config()
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function setRoot(path: string) {
    config.value = await client.set_root(path)
    return config.value
  }

  async function setVersionConfig(input: SetVersionConfigInput) {
    config.value = await client.set_version_config(input)
    return config.value
  }

  /** S5：提醒配置（enabled / dueSoonDays / systemNotifications）持久化到后端 AppConfig。 */
  async function setReminderConfig(input: SetReminderConfigInput) {
    config.value = await client.set_reminder_config(input)
    return config.value
  }

  return { config, loading, error, fetchConfig, setRoot, setVersionConfig, setReminderConfig }
})