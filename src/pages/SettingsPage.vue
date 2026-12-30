<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import { client, errorMessage, isTauri } from '@/api/client'
import { useConfigStore } from '@/stores/config'
import { useSystemStore } from '@/stores/system'
import { formatSize } from '@/lib/format'
import { isMotionEnabled, setMotionEnabled } from '@/lib/motion'
import { toast } from '@/components/toast'
import EmptyState from '@/components/EmptyState.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import AppIcon from '@/components/AppIcon.vue'

/** 设置分类导航：点击定位到对应分节卡片。 */
const SETTINGS_SECTIONS = [
  { id: 'settings-root', label: '工作根目录' },
  { id: 'settings-version', label: '版本策略' },
  { id: 'settings-motion', label: '界面动效' },
  { id: 'settings-reminder', label: '提醒设置' },
  { id: 'settings-diagnostics', label: '系统诊断' },
  { id: 'settings-backup', label: '备份与恢复' },
  { id: 'settings-logs', label: '日志导出' },
]

/** v0.5.8：界面动效开关（默认开，忽略系统「关闭动画」；关闭后刷新页面生效）。 */
const motionOn = ref(isMotionEnabled())
function onMotionChange(v: boolean) {
  setMotionEnabled(v)
}

function scrollToSection(id: string) {
  const el = document.getElementById(id)
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
}

const configStore = useConfigStore()
const system = useSystemStore()
const tauri = isTauri()
const rootInput = ref('')
const saving = ref(false)

const versionAutoSave = ref(true)
const retentionDays = ref(90)
const capacityMb = ref(1024)
const ignoreRules = ref('')
const savingVersion = ref(false)

// S5：提醒配置（set_reminder_config）
const reminderEnabled = ref(true)
const dueSoonDays = ref(3)
const systemNotifications = ref(false)
const savingReminder = ref(false)
const reminderMsg = ref('')

const notifyPermission = computed(() => {
  if (typeof Notification === 'undefined') return '当前环境不支持系统通知'
  switch (Notification.permission) {
    case 'granted':
      return '已授权系统通知'
    case 'denied':
      return '已拒绝（需在系统设置中重新允许）'
    default:
      return '尚未授权（开启系统通知并保存时将请求授权）'
  }
})

// S3：备份 / 恢复 / 日志 / 诊断
const backupDest = ref('')
const includeOriginals = ref(false)
const verifyPath = ref('')
const restoreDest = ref('')
const logDest = ref('')
const verifyResult = ref<{ ok: boolean; issues: string[] } | null>(null)
const backupMsg = ref('')
const restoreMsg = ref('')
const restoredPath = ref('')
const switchingWorkspace = ref(false)
const exportingLogs = ref(false)

const job = computed(() => system.job)
const jobPercent = computed(() => {
  const j = system.job
  if (!j || j.total <= 0) return 0
  return Math.min(100, Math.round((j.done / j.total) * 100))
})

onMounted(async () => {
  try {
    await configStore.fetchConfig()
    const c = configStore.config
    rootInput.value = c?.rootPath ?? ''
    versionAutoSave.value = c?.versionAutoSave ?? true
    retentionDays.value = c?.retentionDays ?? 90
    capacityMb.value = c?.capacityMb ?? 1024
    ignoreRules.value = (c?.ignoreRules ?? []).join(', ')
    reminderEnabled.value = c?.reminderEnabled ?? true
    dueSoonDays.value = c?.dueSoonDays ?? 3
    systemNotifications.value = c?.systemNotifications ?? false
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
  void system.fetchDiagnostics().catch((e) => toast(errorMessage(e), 'error'))
})

async function pickDirectory(target: 'root' | 'backup' | 'restore' | 'log') {
  const selected = await open({ directory: true, multiple: false })
  if (typeof selected !== 'string' || !selected.trim()) return
  if (target === 'root') rootInput.value = selected
  else if (target === 'backup') backupDest.value = selected
  else if (target === 'restore') restoreDest.value = selected
  else logDest.value = selected
}

async function saveRoot() {
  const path = rootInput.value.trim()
  if (!path) {
    toast('请先选择或输入工作根目录', 'error')
    return
  }
  saving.value = true
  try {
    await configStore.setRoot(path)
    toast('工作根目录已更新', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    saving.value = false
  }
}

async function saveVersionConfig() {
  savingVersion.value = true
  try {
    const rules = ignoreRules.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    await configStore.setVersionConfig({
      versionAutoSave: versionAutoSave.value,
      retentionDays: retentionDays.value,
      capacityMb: capacityMb.value,
      ignoreRules: rules,
    })
    toast('版本策略已保存', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    savingVersion.value = false
  }
}

async function saveReminderConfig() {
  const days = Number(dueSoonDays.value)
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    reminderMsg.value = '临期天数须为 1–30 的整数'
    toast(reminderMsg.value, 'error')
    return
  }
  savingReminder.value = true
  reminderMsg.value = ''
  try {
    await configStore.setReminderConfig({
      enabled: reminderEnabled.value,
      dueSoonDays: days,
      systemNotifications: systemNotifications.value,
    })
    // 系统通知：开启时请求授权（浏览器 / WebView 支持时）；桌面端由 Tauri notification 插件处理
    if (systemNotifications.value && reminderEnabled.value && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        await Notification.requestPermission()
      } catch {
        /* 忽略授权请求失败 */
      }
    }
    // 通知顶栏铃铛立即按新配置刷新
    window.dispatchEvent(new Event('xingji:reminders-changed'))
    toast('提醒设置已保存', 'success')
  } catch (e) {
    reminderMsg.value = errorMessage(e)
    toast(reminderMsg.value, 'error')
  } finally {
    savingReminder.value = false
  }
}

/** 启用提醒关闭时联动关闭系统通知（开关禁用并清空，保存时一并持久化）。 */
function onReminderEnabledChange(enabled: boolean) {
  if (!enabled) systemNotifications.value = false
}

// —— S3：诊断 / 备份 / 恢复 / 日志 ——
async function refreshDiag() {
  try {
    await system.fetchDiagnostics()
    toast('诊断信息已刷新', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function runExportBackup() {
  const dest = backupDest.value.trim()
  if (!dest) {
    toast('请填写备份目标目录', 'error')
    return
  }
  backupMsg.value = ''
  try {
    const info = await system.exportBackup(dest, includeOriginals.value)
    if (info.status === 'completed') {
      const result = info.result as { backupPath?: string; path?: string } | undefined
      const path = result?.backupPath ?? result?.path ?? ''
      backupMsg.value = `备份已导出：${path}${includeOriginals.value ? '（含工作原文件）' : '（不含工作原文件）'}`
      if (path) {
        verifyPath.value = path
        if (!restoreDest.value.trim()) restoreDest.value = `${dest.replace(/\/$/, '')}/restore`
      }
      toast('备份导出完成', 'success')
      void system.fetchDiagnostics().catch(() => undefined)
    } else {
      backupMsg.value = `备份失败：${info.message ?? '未知错误'}`
      toast('备份失败', 'error')
    }
  } catch (e) {
    backupMsg.value = errorMessage(e)
    toast(errorMessage(e), 'error')
  }
}

async function runVerifyBackup() {
  const path = verifyPath.value.trim()
  if (!path) {
    toast('请填写备份目录路径', 'error')
    return
  }
  try {
    verifyResult.value = await system.verifyBackup(path)
    toast(verifyResult.value.ok ? '备份校验通过' : '备份校验未通过', verifyResult.value.ok ? 'success' : 'error')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function runRestoreBackup() {
  const path = verifyPath.value.trim()
  const dest = restoreDest.value.trim()
  if (!path) {
    toast('请填写备份目录路径', 'error')
    return
  }
  if (!dest) {
    toast('请填写恢复目标目录（新位置）', 'error')
    return
  }
  restoreMsg.value = ''
  restoredPath.value = ''
  try {
    const info = await system.restoreBackup(path, dest)
    if (info.status === 'completed') {
      const result = info.result as { restorePath?: string; path?: string } | undefined
      restoredPath.value = result?.restorePath ?? result?.path ?? ''
      restoreMsg.value = '恢复完成：' + (restoredPath.value || dest) + '（已校验快照哈希）'
      toast('备份恢复完成', 'success')
    } else {
      restoreMsg.value = `恢复失败：${info.message ?? '未知错误'}`
      toast('恢复失败', 'error')
    }
  } catch (e) {
    restoreMsg.value = errorMessage(e)
    toast(errorMessage(e), 'error')
  }
}

async function selectStartupWorkspace(mode: 'restored' | 'browse' | 'default') {
  switchingWorkspace.value = true
  try {
    let path: string | undefined
    if (mode === 'restored') path = restoredPath.value
    if (mode === 'browse') {
      const selected = await open({ directory: true, multiple: false })
      if (typeof selected !== 'string') return
      path = selected
    }
    await client.select_startup_workspace(path)
    toast(path ? '请重新启动行迹，打开所选恢复工作区' : '请重新启动行迹，返回默认工作区', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    switchingWorkspace.value = false
  }
}

async function runExportLogs() {
  const dest = logDest.value.trim()
  if (!dest) {
    toast('请填写日志导出目录', 'error')
    return
  }
  exportingLogs.value = true
  try {
    await system.exportLogs(dest)
    toast('脱敏日志已导出（不含正文与凭据）', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    exportingLogs.value = false
  }
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>系统设置</h1>
    </div>
  </div>

  <div v-if="configStore.config" class="settingslayout">
    <nav class="settingsnav" aria-label="设置分类">
      <button
        v-for="s in SETTINGS_SECTIONS"
        :key="s.id"
        type="button"
        class="navitem"
        @click="scrollToSection(s.id)"
      >
        {{ s.label }}
      </button>
    </nav>

    <div class="stack">
      <section id="settings-root" class="info">
        <div class="sectionhead">
          <h3>工作根目录</h3>
          <button type="button" class="primary" :disabled="saving" @click="saveRoot">保存路径</button>
        </div>
        <p class="secthint">新建任务的标准目录与工作文件将在根目录下按「专题 / 编号_任务名 /」组织。</p>
        <div class="field">
          <label>当前路径</label>
          <div class="path">{{ configStore.config.rootPath ?? '未设置' }}</div>
        </div>
        <div class="field">
          <label>设置路径</label>
          <div class="pathrow">
            <input v-model="rootInput" :placeholder="tauri ? '点击「选择目录」' : '输入本地目录路径'" :readonly="tauri" />
            <button v-if="tauri" type="button" @click="pickDirectory('root')">选择目录…</button>
          </div>
        </div>
        <div class="sectnote">数据与快照目录：<span class="pathinline">{{ configStore.config.dataDir }}</span></div>
      </section>

      <section id="settings-version" class="info">
        <div class="sectionhead">
          <h3>版本策略</h3>
          <button type="button" class="primary" :disabled="savingVersion" @click="saveVersionConfig">保存版本策略</button>
        </div>
        <div class="field">
          <label>自动快照</label>
          <div class="switchrow">
            <AppSwitch v-model="versionAutoSave" aria-label="自动快照" />
            <span class="switchhint">
              {{ versionAutoSave ? '文件变化时自动生成快照；重新开启后，停用期间的改动会在下次扫描时补存当前版本。' : '已关闭：仅在手动操作时生成版本' }}
            </span>
          </div>
        </div>
        <div class="field">
          <label>保留周期（天）</label>
          <input v-model.number="retentionDays" type="number" min="1" />
        </div>
        <div class="field">
          <label>仓库容量（MB）</label>
          <input v-model.number="capacityMb" type="number" min="1" />
        </div>
        <div class="field">
          <label>忽略规则</label>
          <input v-model="ignoreRules" placeholder="逗号分隔，例如 ~$*, .git, .DS_Store" />
        </div>
        <div class="sectnote">达到容量上限或保留期后，普通快照自动清理；关键版本与归档引用不可清理。</div>
      </section>

      <section id="settings-motion" class="info">
        <div class="sectionhead">
          <h3>界面动效</h3>
        </div>
        <p class="secthint">
          空间折叠、流光、粒子等界面动效默认开启；不随 Windows 系统「关闭动画」设置失效。
        </p>
        <div class="field">
          <label>界面动效</label>
          <div class="switchrow">
            <AppSwitch v-model="motionOn" label="界面动效" @change="onMotionChange" />
            <span class="switchhint">
              {{ motionOn ? '已开启：3D 折叠、流光、粒子等动效正常播放。' : '已关闭：所有动画/过渡即时完成（切换后页面刷新）。' }}
            </span>
          </div>
        </div>
        <div class="sectnote">关闭后界面会立即刷新；再次开启同样刷新生效。</div>
      </section>

      <section id="settings-reminder" class="info">
        <div class="sectionhead">
          <h3>提醒设置</h3>
          <button type="button" class="primary" :disabled="savingReminder" @click="saveReminderConfig">
            {{ savingReminder ? '保存中…' : '保存提醒设置' }}
          </button>
        </div>
        <p class="secthint">按日 / 临期（≤ N 天）/ 超期在顶栏铃铛提醒；支持稍后提醒（+1 天）与忽略，仅提醒未完成、未取消的任务。</p>
        <div class="field">
          <label>启用提醒</label>
          <div class="switchrow">
            <AppSwitch v-model="reminderEnabled" aria-label="启用提醒" @change="onReminderEnabledChange" />
            <span class="switchhint">
              {{ reminderEnabled ? '已开启：顶栏展示按日 / 临期 / 超期提醒' : '已关闭：顶栏铃铛隐藏，不再生成提醒' }}
            </span>
          </div>
        </div>
        <div class="field">
          <label>临期阈值（天，1–30）</label>
          <input v-model.number="dueSoonDays" type="number" min="1" max="30" aria-label="临期阈值" />
        </div>
        <div class="field">
          <label>系统通知</label>
          <div class="switchrow">
            <AppSwitch v-model="systemNotifications" aria-label="系统通知" :disabled="!reminderEnabled" />
            <span class="switchhint">
              {{
                !reminderEnabled
                  ? '启用提醒关闭时不可开启系统通知（仅应用内铃铛）'
                  : systemNotifications
                    ? '已开启：应用关闭期间可选系统级通知'
                    : '已关闭：仅应用内铃铛'
              }}
            </span>
          </div>
        </div>
        <div class="field">
          <label>通知权限</label>
          <div class="muted">{{ notifyPermission }}</div>
        </div>
        <div v-if="reminderMsg" class="notice warn" style="margin-top:10px">{{ reminderMsg }}</div>
        <div class="sectnote">系统通知需在系统设置中允许；未授权时仅应用内铃铛提醒。</div>
      </section>

      <section id="settings-diagnostics" class="info">
        <div class="sectionhead">
          <h3>系统诊断</h3>
          <button
            type="button"
            class="iconbtn"
            aria-label="刷新诊断"
            title="刷新诊断"
            :disabled="system.loadingDiag"
            @click="refreshDiag"
          >
            <AppIcon name="refresh-cw" :size="16" />
          </button>
        </div>
        <div v-if="system.diagnostics" class="diag">
          <div class="diagrow">
            <span class="muted">文件监听</span>
            <b :class="system.diagnostics.watchRunning ? 'ok' : 'bad'">
              {{ system.diagnostics.watchRunning ? '运行中' : '未运行' }}
            </b>
          </div>
          <div class="diagrow">
            <span class="muted">最近扫描</span>
            <span>{{ system.diagnostics.lastScanAt ?? '—' }}</span>
          </div>
          <div class="diagrow">
            <span class="muted">数据库大小</span>
            <span>{{ formatSize(system.diagnostics.dbSizeBytes) }}</span>
          </div>
          <div class="diagrow">
            <span class="muted">快照数量 / 容量</span>
            <span>{{ system.diagnostics.snapshotCount }} 个 / {{ formatSize(system.diagnostics.snapshotBytes) }}</span>
          </div>
          <div class="diagblock">
            <div class="muted">缺失文件（{{ system.diagnostics.missingFiles.length }}）</div>
            <ul v-if="system.diagnostics.missingFiles.length" class="diaglist">
              <li v-for="f in system.diagnostics.missingFiles" :key="f.fileId">
                <span class="path">{{ f.path }}</span>
              </li>
            </ul>
            <div v-else class="muted">无</div>
          </div>
          <div class="diagblock">
            <div class="muted">最近错误（{{ system.diagnostics.recentErrors.length }}）</div>
            <ul v-if="system.diagnostics.recentErrors.length" class="diaglist">
              <li v-for="(e, i) in system.diagnostics.recentErrors" :key="i">
                <small class="muted">{{ e.at }}</small>
                <span class="tag high" style="margin:0 6px">{{ e.code }}</span>{{ e.message }}
              </li>
            </ul>
            <div v-else class="muted">无</div>
          </div>
        </div>
        <div v-else class="muted">加载诊断信息中…</div>
      </section>

      <section id="settings-backup" class="info">
        <div class="sectionhead">
          <h3>备份与恢复</h3>
        </div>
        <p class="secthint">备份包含元数据库、快照仓库与清单；勾选「含工作原文件」时一并备份工作原文件。恢复写入新目录，不覆盖现有数据，并校验快照哈希。</p>
        <div class="field">
          <label>备份目标目录</label>
          <div class="pathrow">
            <input v-model="backupDest" :placeholder="tauri ? '点击「选择目录」' : '输入备份目标目录'" :readonly="tauri" />
            <button v-if="tauri" type="button" @click="pickDirectory('backup')">选择目录…</button>
            <button type="button" class="primary" :disabled="system.running" @click="runExportBackup">
              {{ system.running && job?.kind === 'backup' ? '备份中…' : '导出备份' }}
            </button>
          </div>
        </div>
        <div class="field">
          <label>工作原文件</label>
          <label class="inline-check">
            <input v-model="includeOriginals" type="checkbox" />
            同时备份工作原文件（originals/）
          </label>
        </div>
        <div v-if="job" class="notice jobbar">
          <span>{{ job.kind === 'backup' ? '备份' : job.kind === 'restore' ? '恢复' : job.kind }} · {{ job.message }}</span>
          <div class="progress"><div :style="{ width: jobPercent + '%' }"></div></div>
        </div>
        <div v-if="backupMsg" class="notice" style="margin-top:10px">{{ backupMsg }}</div>

        <div class="sep"></div>

        <div class="field">
          <label>校验/恢复备份路径</label>
          <div class="pathrow">
            <input v-model="verifyPath" placeholder="已导出备份目录路径" />
            <button type="button" :disabled="system.running" @click="runVerifyBackup">校验备份</button>
          </div>
        </div>
        <div v-if="verifyResult" class="notice" :class="{ warn: !verifyResult.ok }" style="margin-bottom:10px">
          <template v-if="verifyResult.ok">备份校验通过（版本与快照哈希一致）。</template>
          <template v-else>
            备份校验未通过：
            <ul class="misslist">
              <li v-for="i in verifyResult.issues" :key="i">{{ i }}</li>
            </ul>
          </template>
        </div>
        <div class="field">
          <label>恢复目标目录</label>
          <div class="pathrow">
            <input v-model="restoreDest" :placeholder="tauri ? '点击「选择目录」' : '输入恢复目标目录（新位置）'" :readonly="tauri" />
            <button v-if="tauri" type="button" @click="pickDirectory('restore')">选择目录…</button>
            <button type="button" :disabled="system.running" @click="runRestoreBackup">
              <AppIcon name="history" :size="14" />
              <span>{{ system.running && job?.kind === 'restore' ? '恢复中…' : '恢复备份' }}</span>
            </button>
          </div>
        </div>
        <div v-if="restoreMsg" class="notice" style="margin-top:10px">{{ restoreMsg }}</div>
        <template v-if="tauri">
          <p class="secthint" style="margin-top:12px">恢复后可指定下次启动的工作区（重启行迹后生效）：</p>
          <div class="pathrow">
            <button v-if="restoredPath" type="button" :disabled="switchingWorkspace" @click="selectStartupWorkspace('restored')">
              下次启动打开此工作区
            </button>
            <button type="button" :disabled="switchingWorkspace" @click="selectStartupWorkspace('browse')">选择已恢复工作区…</button>
            <button type="button" :disabled="switchingWorkspace" @click="selectStartupWorkspace('default')">下次启动打开默认工作区</button>
          </div>
        </template>
        <div class="sectnote risk">
          <AppIcon name="triangle-alert" :size="14" />
          <span>仅备份数据库无法恢复文档：备份必须包含快照仓库；恢复后自动校验快照哈希，失败不留指向缺失内容的成功记录。</span>
        </div>
      </section>

      <section id="settings-logs" class="info">
        <div class="sectionhead">
          <h3>日志导出</h3>
          <button type="button" class="primary" :disabled="exportingLogs" @click="runExportLogs">导出日志</button>
        </div>
        <p class="secthint">导出脱敏运行日志，不含文档正文与凭据。</p>
        <div class="field">
          <label>日志导出目录</label>
          <div class="pathrow">
            <input v-model="logDest" :placeholder="tauri ? '点击「选择目录」' : '输入日志导出目录'" :readonly="tauri" />
            <button v-if="tauri" type="button" @click="pickDirectory('log')">选择目录…</button>
          </div>
        </div>
      </section>
    </div>
  </div>

  <EmptyState v-else-if="configStore.loading" title="加载中…" />
</template>

<style scoped>
.settingslayout {
  display: grid;
  grid-template-columns: 188px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.settingsnav {
  position: sticky;
  top: 82px;
  display: grid;
  gap: 2px;
  padding: 8px 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-card);
}
.navitem {
  justify-content: flex-start;
  width: 100%;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  box-shadow: none;
  font-size: 13px;
  color: var(--text);
  text-align: left;
  font-weight: 500;
}
.navitem:hover {
  background: var(--primary-softer);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.navitem:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
.stack {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.info {
  padding: 22px 24px;
  scroll-margin-top: 82px;
}
.info + .info {
  border-top: 1px solid var(--border);
}
.sectionhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 10px;
}
.info h3 {
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  line-height: 1.35;
  margin: 0;
  color: var(--text-head);
}
.secthint {
  margin: 0 0 10px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-muted);
  max-width: 92ch;
}
.sectnote {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 12px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
  max-width: 96ch;
}
.sectnote.risk {
  padding: 9px 12px;
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
  border-radius: var(--radius-btn);
  margin-top: 14px;
}
.sectnote.risk svg {
  flex: none;
  margin-top: 2px;
}
.pathinline {
  font-family: var(--font-code);
  overflow-wrap: anywhere;
}
.field {
  grid-template-columns: 132px minmax(0, 1fr);
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-faint);
}
.field:last-of-type {
  border-bottom: 0;
}
.field > label:first-child {
  padding-top: 8px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-muted);
}
.pathrow {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.pathrow input {
  flex: 1;
  min-width: 240px;
}
.switchrow {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-height: 36px;
}
.switchhint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  cursor: pointer;
}
.iconbtn {
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.iconbtn:hover {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.iconbtn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.diag {
  display: grid;
  gap: 2px;
  padding: 8px 14px 12px;
  background: var(--surface-2);
  border-radius: var(--radius-card);
}
.diagrow {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px dashed var(--border);
  font-size: 13px;
}
.ok {
  color: var(--success-emphasis);
}
.bad {
  color: var(--danger-emphasis);
}
.diagblock {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-faint);
}
.diaglist {
  margin: 6px 0 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 12.5px;
}
.sep {
  border-top: 1px solid var(--border-soft);
  margin: 18px 0;
}
.jobbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.notice.warn {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.misslist {
  margin: 6px 0 0;
  padding-left: 20px;
}
@media (max-width: 1000px) {
  .settingslayout {
    grid-template-columns: 1fr;
  }
  .settingsnav {
    position: static;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 8px 10px;
  }
  .navitem {
    width: auto;
  }
  .stack {
    overflow: visible;
  }
}
@media (max-width: 650px) {
  .field {
    grid-template-columns: 1fr;
    gap: 6px;
  }
  .field > label:first-child {
    padding-top: 0;
  }
  .info {
    padding: 18px 16px;
  }
}
</style>
