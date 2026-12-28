import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeChatEvent } from '@/api/client'
import type {
  ChatCitation,
  ChatErrorPayload,
  ChatEvent,
  ChatMessage,
  ChatMessagePayload,
  ChatScope,
  ChatSession,
  ChatStatusPayload,
  ChatToolCallPayload,
  CreateSessionInput,
  Grant,
  SendMessageInput,
} from '@/api/types'

export const useChatStore = defineStore('chat', () => {
  const sessions = ref<ChatSession[]>([])
  const messages = ref<ChatMessage[]>([])
  const grants = ref<Grant[]>([])
  const activeSessionId = ref<number | null>(null)
  const running = ref(false)
  const liveStatus = ref('')
  const liveError = ref('')
  let unlisten: (() => void) | null = null

  async function fetchSessions() {
    sessions.value = await client.list_sessions()
  }
  async function fetchGrants() {
    grants.value = await client.list_authorized_roots()
  }
  async function fetchMessages(sessionId: number) {
    // 兼容后端省略空数组：citations/toolCalls 缺省归一化为 []
    const list = await client.list_messages(sessionId)
    messages.value = list.map((m) => ({ ...m, citations: m.citations ?? [], toolCalls: m.toolCalls ?? [] }))
  }

  async function selectSession(id: number) {
    activeSessionId.value = id
    liveStatus.value = ''
    liveError.value = ''
    running.value = false
    await fetchMessages(id)
  }

  // —— chat://event 事件级流式处理 ——
  function onEvent(e: ChatEvent) {
    if (e.sessionId !== activeSessionId.value) return
    switch (e.type) {
      case 'status': {
        const p = e.payload as ChatStatusPayload
        liveStatus.value = p.message
        if (p.phase === 'done' || p.phase === 'stopped' || p.phase === 'error') {
          running.value = false
          void Promise.all([
            fetchMessages(e.sessionId).catch(() => undefined),
            fetchSessions().catch(() => undefined),
          ])
        }
        break
      }
      case 'tool_call': {
        const p = e.payload as ChatToolCallPayload
        const msg = messages.value.find((m) => m.id === p.messageId)
        if (msg) {
          const i = msg.toolCalls.findIndex((t) => t.id === p.toolCall.id)
          if (i >= 0) msg.toolCalls[i] = p.toolCall
          else msg.toolCalls.push(p.toolCall)
        }
        break
      }
      case 'message': {
        const p = e.payload as ChatMessagePayload
        const msg: ChatMessage = {
          ...p.message,
          citations: p.message.citations ?? [],
          toolCalls: p.message.toolCalls ?? [],
        }
        const i = messages.value.findIndex((m) => m.id === msg.id)
        if (i >= 0) messages.value[i] = msg
        else messages.value.push(msg)
        break
      }
      case 'citation': {
        const p = e.payload as { messageId: number; citation: ChatCitation }
        const msg = messages.value.find((m) => m.id === p.messageId)
        if (msg && !msg.citations.some((c) => c.id === p.citation.id)) msg.citations.push(p.citation)
        break
      }
      case 'error': {
        const p = e.payload as ChatErrorPayload
        liveError.value = p.message
        break
      }
    }
  }

  async function subscribe() {
    if (unlisten) return
    unlisten = await subscribeChatEvent(onEvent)
  }
  function unsubscribe() {
    if (unlisten) {
      unlisten()
      unlisten = null
    }
  }

  async function createSession(input: CreateSessionInput = {}) {
    const s = await client.create_session(input)
    await fetchSessions()
    await selectSession(s.id)
    return s
  }

  async function renameSession(id: number, title: string) {
    const s = await client.rename_session(id, title)
    await fetchSessions()
    return s
  }

  async function deleteSession(id: number) {
    await client.delete_session(id)
    await fetchSessions()
    if (activeSessionId.value === id) {
      const next = sessions.value[0] ?? null
      if (next) await selectSession(next.id)
      else {
        activeSessionId.value = null
        messages.value = []
      }
    }
  }

  async function grantRoot(path: string) {
    const g = await client.grant_root({ path, mode: 'read' })
    await fetchGrants()
    return g
  }

  async function revokeRoot(id: number) {
    await client.revoke_root(id)
    await fetchGrants()
  }

  async function sendMessage(input: SendMessageInput) {
    liveError.value = ''
    running.value = true
    liveStatus.value = '正在连接模型…'
    try {
      const { jobId } = await client.send_message(input)
      await Promise.all([
        fetchMessages(input.sessionId).catch(() => undefined),
        fetchSessions().catch(() => undefined),
      ])
      return jobId
    } catch (e) {
      if (activeSessionId.value === input.sessionId) {
        running.value = false
        liveStatus.value = ''
      }
      throw e
    }
  }

  async function cancelTurn(sessionId: number) {
    await client.cancel_turn(sessionId)
    await Promise.all([
      fetchMessages(sessionId).catch(() => undefined),
      fetchSessions().catch(() => undefined),
    ])
  }

  return {
    sessions,
    messages,
    grants,
    activeSessionId,
    running,
    liveStatus,
    liveError,
    fetchSessions,
    fetchGrants,
    fetchMessages,
    selectSession,
    subscribe,
    unsubscribe,
    createSession,
    renameSession,
    deleteSession,
    grantRoot,
    revokeRoot,
    sendMessage,
    cancelTurn,
  }
})