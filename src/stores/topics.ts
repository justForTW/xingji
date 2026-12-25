import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type { CreateTopicInput, Topic, UpdateTopicInput } from '@/api/types'

export const useTopicsStore = defineStore('topics', () => {
  const topics = ref<Topic[]>([])
  const archived = ref<Topic[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchList(includeArchived = false) {
    loading.value = true
    error.value = null
    try {
      if (includeArchived) {
        const all = await client.list_topics(true)
        topics.value = all.filter((t) => !t.archived)
        archived.value = all.filter((t) => t.archived)
      } else {
        topics.value = await client.list_topics(false)
      }
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function create(input: CreateTopicInput) {
    const topic = await client.create_topic(input)
    topics.value.push(topic)
    return topic
  }

  async function update(input: UpdateTopicInput) {
    const topic = await client.update_topic(input)
    const i = topics.value.findIndex((t) => t.id === topic.id)
    if (i >= 0) topics.value[i] = topic
    return topic
  }

  async function setArchived(id: number, archivedValue: boolean) {
    const topic = await client.set_topic_archived(id, archivedValue)
    topics.value = topics.value.filter((t) => t.id !== id)
    if (archivedValue) archived.value.push(topic)
    else {
      archived.value = archived.value.filter((t) => t.id !== id)
      topics.value.push(topic)
    }
    return topic
  }

  return { topics, archived, loading, error, fetchList, create, update, setArchived }
})