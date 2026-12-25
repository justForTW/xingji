import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type { ListVersionsInput, MarkVersionInput, RestoreVersionInput, Version } from '@/api/types'

export const useVersionsStore = defineStore('versions', () => {
  const versions = ref<Version[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchVersions(input: ListVersionsInput) {
    loading.value = true
    error.value = null
    try {
      versions.value = await client.list_versions(input)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function markVersion(input: MarkVersionInput): Promise<Version> {
    const v = await client.mark_version(input)
    await fetchVersions({ documentId: input.documentId })
    return v
  }

  async function restoreVersion(input: RestoreVersionInput) {
    const result = await client.restore_version(input)
    return result
  }

  return { versions, loading, error, fetchVersions, markVersion, restoreVersion }
})