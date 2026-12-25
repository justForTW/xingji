import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type {
  Archive,
  ArchiveTaskInput,
  ArchiveValidation,
  ListResultsInput,
  MarkResultInput,
  Result,
} from '@/api/types'

export const useArchiveStore = defineStore('archive', () => {
  const results = ref<Result[]>([])
  const validation = ref<ArchiveValidation | null>(null)
  const lastArchive = ref<Archive | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchResults(input: ListResultsInput = {}) {
    loading.value = true
    error.value = null
    try {
      results.value = await client.list_results(input)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function markResult(input: MarkResultInput) {
    return await client.mark_result(input)
  }

  async function validateArchive(taskId: number) {
    validation.value = await client.validate_archive(taskId)
    return validation.value
  }

  async function archiveTask(input: ArchiveTaskInput) {
    const archive = await client.archive_task(input)
    lastArchive.value = archive
    return archive
  }

  function resetValidation() {
    validation.value = null
  }

  return { results, validation, lastArchive, loading, error, fetchResults, markResult, validateArchive, archiveTask, resetValidation }
})