<script setup lang="ts">
/**
 * 主管直接設定或提早解除一位玩家的房間禁入。新的時長從現在重新起算，可以比原本短；兩種都要寫原因。
 */
import { ref } from "vue";
import PresetSheet from "@/components/preset/PresetSheet.vue";
import { dateTime } from "@/lib/format";
import { ROOM_MUTE_KEYS, ROOM_REASON_MAX, clearRoomMute, muteLabel, operations, roomModerationError, setRoomMute, type RoomMute } from "@/lib/room-moderation";
import { useSession } from "@/lib/session";

const props = defineProps<{ handle: string; name: string; until: number | null }>();
const emit = defineEmits<{ close: []; changed: [until: number | null] }>();
const session = useSession();
const duration = ref<RoomMute | null>(null);
const reason = ref("");
const busy = ref(false);
const error = ref("");
const operationId = operations();

async function send(next: RoomMute | null) {
  const note = reason.value.trim();
  if (busy.value || !note) return;
  busy.value = true; error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const body = { reason: note, operationId: operationId([next, note]) };
    emit("changed", next ? (await setRoomMute(token, props.handle, { ...body, duration: next })).until : (await clearRoomMute(token, props.handle, body), null));
  } catch (err) { error.value = roomModerationError(err, "action"); }
  finally { busy.value = false; }
}
</script>

<template>
  <PresetSheet :title="$t('roomReview.mute.title', { name })" testid="room-mute" @close="emit('close')">
    <form class="mute" @submit.prevent="duration && send(duration)">
      <p class="muted">{{ $t("roomReview.fact.mute") }}{{ $t("roomReview.separator") }}{{ until ? $t("roomReview.fact.muteUntil", { time: dateTime(until) }) : $t("roomReview.fact.muteNone") }}</p>
      <fieldset>
        <legend>{{ $t("roomReview.mute.length") }}</legend>
        <div class="mute__lengths">
          <label v-for="key in ROOM_MUTE_KEYS" :key="key" class="pickbox"><input v-model="duration" type="radio" name="room-mute" :value="key" /><span>{{ muteLabel(key) }}</span></label>
        </div>
      </fieldset>
      <label class="mute__reason"><span>{{ $t("roomReview.mute.reason") }}</span>
        <textarea v-model="reason" class="input" rows="2" autocomplete="off" required :maxlength="ROOM_REASON_MAX" />
      </label>
      <p v-if="error" class="notice notice--error" role="alert">{{ $t(`roomReview.error.${error}`) }}</p>
      <div class="modal__actions">
        <button v-if="until" type="button" class="btn" :disabled="busy || !reason.trim()" data-testid="room-mute-clear" @click="send(null)">{{ $t("roomReview.mute.clear") }}</button>
        <button type="submit" class="btn btn--primary" :disabled="busy || !duration || !reason.trim()" data-testid="room-mute-save">{{ $t("roomReview.mute.save") }}</button>
      </div>
    </form>
  </PresetSheet>
</template>

<style scoped src="./pickbox.css"></style>
<style scoped>
.mute { display: grid; gap: var(--s-4); }
.mute fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
.mute legend { padding: 0; margin-bottom: var(--s-2); font-size: 14px; font-weight: 600; }
.mute__lengths { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: var(--s-2); }
.mute__reason { display: grid; gap: 6px; font-size: 14px; font-weight: 600; }
.mute__reason textarea { font-weight: 400; }
</style>
