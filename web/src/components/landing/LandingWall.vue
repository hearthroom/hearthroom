<script setup lang="ts">
/**
 * 封面牆（ui.md v8 §4.3）：只有真實封面的直向漂移牆。桌機五欄、手機只留第 2、4 欄；
 * 每欄一個無限的 translateY 動畫（欄內內容複製一份接在後面才無縫），另以 CSS translate 做捲動視差，兩者互不衝突。
 * 封面沒有存長寬：磚先用 3:4 佔位，圖載入後照實際比例（夾 0.5–1.25）。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { RouterLink } from "vue-router";
import type { LandingCard } from "@/lib/api";
import { cardStill } from "@/lib/card-thumb";
import { WALL_COLUMNS, columnShift, tileRatio, wallColumns } from "@/lib/landing-wall";

const props = defineProps<{ cards: LandingCard[] | null; lp: (path: string) => string }>();
const emit = defineEmits<{ tap: [] }>();

const loading = computed(() => props.cards === null);
/** 載入中先畫 30 塊色塊維持構圖；資料回來不足 12 張就整面牆不畫 */
const columns = computed(() => (loading.value ? wallColumns(Array.from({ length: 30 }, () => null)) : wallColumns(props.cards ?? [])));
const ratios = reactive(new Map<string, number>());
const onLoad = (id: string, e: Event) => {
  const img = e.target as HTMLImageElement;
  ratios.set(id, tileRatio(img.naturalWidth, img.naturalHeight));
};
const broken = reactive(new Set<string>());

const wall = ref<HTMLElement | null>(null);
const shifts = ref<number[]>(WALL_COLUMNS.map(() => 0));
let frame = 0;
let io: IntersectionObserver | null = null;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const measure = () => {
  frame = 0;
  const el = wall.value;
  if (!el || reduced()) return;
  const mid = window.innerHeight / 2;
  shifts.value = Array.from(el.querySelectorAll<HTMLElement>("[data-wall-column]"), (col, i) => {
    const r = col.getBoundingClientRect();
    return columnShift(mid - (r.top + r.height / 2), WALL_COLUMNS[i].parallax);
  });
};
const schedule = () => {
  if (!frame) frame = requestAnimationFrame(measure);
};
onMounted(() => {
  if (typeof IntersectionObserver !== "function" || !wall.value) return;
  io = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) {
      window.addEventListener("scroll", schedule, { passive: true });
      schedule();
    } else window.removeEventListener("scroll", schedule);
  });
  io.observe(wall.value);
});
onBeforeUnmount(() => {
  io?.disconnect();
  window.removeEventListener("scroll", schedule);
  if (frame) cancelAnimationFrame(frame);
});
</script>

<template>
  <div v-if="columns" ref="wall" class="wall" :class="{ 'wall--loading': loading }" data-landing-wall>
    <div
      v-for="(col, i) in columns"
      :key="i"
      class="wall__col"
      :class="{ 'wall__col--phone': i === 1 || i === 3, 'wall__col--up': WALL_COLUMNS[i].up }"
      :style="{ '--w': `${WALL_COLUMNS[i].width}px`, '--period': `${WALL_COLUMNS[i].period}s`, '--delay': `${WALL_COLUMNS[i].delay}s`, translate: `0 ${shifts[i].toFixed(1)}px` }"
      data-wall-column
    >
      <div class="wall__track">
        <template v-for="copy in [0, 1]" :key="copy">
          <template v-for="(card, j) in col" :key="`${copy}-${j}`">
            <span v-if="!card" class="wall__tile wall__tile--ghost" />
            <RouterLink
              v-else
              :to="props.lp(`/cards/${card.id}`)"
              class="wall__tile"
              :style="{ aspectRatio: String(ratios.get(card.id) ?? 0.75) }"
              :aria-hidden="copy === 1 ? 'true' : undefined"
              :tabindex="copy === 1 ? -1 : undefined"
              :aria-label="copy === 1 ? undefined : card.name"
              data-landing-wall-tile
              @click="emit('tap')"
            >
              <img v-if="!broken.has(card.id)" :src="cardStill(card.cover, 300)" alt="" loading="lazy" decoding="async" @load="onLoad(card.id, $event)" @error="broken.add(card.id)" />
            </RouterLink>
          </template>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wall {
  position: relative; height: clamp(600px, 64cqw, 760px); overflow: hidden; display: flex; justify-content: center; gap: 18px; margin: 0 -10vw;
  -webkit-mask-image: linear-gradient(transparent, #000 14%, #000 86%, transparent); mask-image: linear-gradient(transparent, #000 14%, #000 86%, transparent);
}
.wall__col { flex: none; width: var(--w); }
.wall__track {
  display: flex; flex-direction: column; gap: 16px; padding-bottom: 16px;
  animation: lp-drift var(--period) linear infinite; animation-delay: var(--delay);
}
.wall__col--up .wall__track { animation-direction: reverse; }
.wall__tile {
  display: block; position: relative; width: 100%; aspect-ratio: .75; border-radius: 12px; overflow: hidden;
  background: var(--surface-2); box-shadow: 0 0 0 1px rgba(255, 255, 255, .5), 0 14px 30px -12px rgba(60, 80, 140, .45);
}
.wall__tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wall--loading .wall__track { animation: none; }
.wall__tile--ghost::before { content: ""; position: absolute; inset: 0; background: linear-gradient(100deg, transparent 30%, rgba(255, 255, 255, .45) 50%, transparent 70%); }
@keyframes lp-drift { from { transform: translateY(0); } to { transform: translateY(-50%); } }

@container (max-width: 760px) {
  .wall { height: 560px; margin: 0 -16px; }
  .wall__col { display: none; width: calc(var(--w) * .7); }
  .wall__col--phone { display: block; }
}
@media (prefers-reduced-motion: reduce) {
  .wall__track { animation: none; }
  .wall__col { translate: none !important; }
}
</style>
