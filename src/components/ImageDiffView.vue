<script setup lang="ts">
import { computed } from 'vue'
import type { ImageDiff } from '@/api/types'

/** v0.5.4：图片版本像素级差异（旧图 / 新图 / 差异遮罩 + 统计 / 限制说明）。
 *  VersionsPage 内联对比与 VersionDiffModal 全屏对比共用，保证信息一致。 */
const props = defineProps<{
  image: ImageDiff
  fromLabel: string
  toLabel: string
}>()

const dimsChanged = computed(
  () =>
    props.image.fromWidth !== props.image.toWidth ||
    props.image.fromHeight !== props.image.toHeight,
)
/** 真正的「像素一致」：尺寸未变、无降级/限制、changedPixels=0。尺寸变化时后端 changedPixels 也为 0，不能算一致。 */
const unchanged = computed(
  () =>
    props.image.changedPixels === 0 &&
    !dimsChanged.value &&
    !props.image.degraded &&
    !props.image.limitation,
)
const ratioText = computed(() => `${(props.image.changedRatio * 100).toFixed(2)}%`)
const meanText = computed(() => props.image.meanAbsDiff.toFixed(2))
const bboxText = computed(() => {
  const b = props.image.bbox
  if (!b) return ''
  return `x=${b[0]}, y=${b[1]}, ${b[2]} × ${b[3]}`
})
const mediaSummary = computed(
  () => `${props.image.fromMediaType || '图片'} → ${props.image.toMediaType || '图片'}`,
)
</script>

<template>
  <div class="image-diff" data-testid="image-diff">
    <div class="image-notice">
      <span v-if="unchanged" class="tag add">两版本图片像素一致</span>
      <span v-else-if="image.degraded" class="tag high">已降级（未逐像素对比）</span>
      <span v-else-if="dimsChanged" class="tag high">尺寸已变化</span>
      <span v-else class="tag mod">图片像素有变化</span>
      <span class="muted image-media">{{ mediaSummary }}</span>
    </div>

    <dl class="image-stats">
      <div class="image-stat">
        <dt>尺寸</dt>
        <dd>{{ image.fromWidth }} × {{ image.fromHeight }} → {{ image.toWidth }} × {{ image.toHeight }} px</dd>
      </div>
      <div class="image-stat">
        <dt>变化像素</dt>
        <dd>{{ image.changedPixels }}（{{ ratioText }}）</dd>
      </div>
      <div class="image-stat">
        <dt>平均差异</dt>
        <dd>{{ meanText }} / 255</dd>
      </div>
      <div v-if="image.bbox" class="image-stat">
        <dt>变化区域 bbox</dt>
        <dd>{{ bboxText }}</dd>
      </div>
    </dl>

    <div v-if="image.degraded" class="notice warn image-degraded" role="status">
      图片比对已降级：{{ image.limitation || '图片过大或无法完整解析，仅展示预览。' }}
    </div>
    <div v-else-if="image.limitation" class="notice image-limitation">限制：{{ image.limitation }}</div>

    <div class="image-grid">
      <figure class="image-cell">
        <figcaption>旧版本 · {{ fromLabel }}</figcaption>
        <img
          v-if="image.fromDataUrl"
          :src="image.fromDataUrl"
          :alt="`旧版本图片 · ${fromLabel}`"
          data-image-role="from"
        />
        <div v-else class="image-missing muted">暂无旧版本预览图</div>
      </figure>
      <figure class="image-cell">
        <figcaption>新版本 · {{ toLabel }}</figcaption>
        <img
          v-if="image.toDataUrl"
          :src="image.toDataUrl"
          :alt="`新版本图片 · ${toLabel}`"
          data-image-role="to"
        />
        <div v-else class="image-missing muted">暂无新版本预览图</div>
      </figure>
      <figure class="image-cell">
        <figcaption>差异遮罩（变化像素标红）</figcaption>
        <img
          v-if="image.diffDataUrl"
          :src="image.diffDataUrl"
          alt="差异遮罩图"
          data-image-role="diff"
        />
        <div v-else class="image-missing muted">{{ unchanged ? '无差异像素' : '暂无差异遮罩图' }}</div>
      </figure>
    </div>

    <p v-if="unchanged" class="image-same muted">两版本图片像素一致（changedPixels = 0）。</p>
    <p v-else-if="dimsChanged" class="image-dims-hint muted">
      旧新图片尺寸不同，后端不做逐像素统计；请结合预览与限制说明查看。
    </p>
  </div>
</template>

<style scoped>
.image-diff {
  display: grid;
  gap: 10px;
}
.image-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.image-media {
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.image-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 6px 14px;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-2, var(--surface));
}
.image-stat {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.image-stat dt {
  font-size: 11px;
  color: var(--text-muted);
}
.image-stat dd {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.image-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.image-cell {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.image-cell figcaption {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.image-cell img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
}
.image-missing {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 84px;
  border: 1px dashed var(--border);
  border-radius: 6px;
  font-size: 12px;
  text-align: center;
  padding: 8px;
}
.image-degraded,
.image-limitation {
  font-size: 12px;
}
.image-same,
.image-dims-hint {
  font-size: 12px;
  margin: 0;
}
@media (max-width: 900px) {
  .image-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
