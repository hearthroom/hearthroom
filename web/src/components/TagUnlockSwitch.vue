<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { tagLabel, type TagEntry } from "../../../shared/tag-catalog";
import { adultTagsVisible } from "@/lib/adult-consent";
import { setTagUnlocked } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{ tag: TagEntry }>();
const emit = defineEmits<{ saved: [unlocked: boolean] }>();
const session = useSession();
const { t } = useI18n();
const { locale } = useLocalePath();
const checked = computed(() => session.profile?.unlockedTags?.includes(props.tag.key) ?? false);
const busy = ref(false);
const error = ref("");

async function change(event: Event) {
  const input = event.target as HTMLInputElement;
  const requested = input.checked;
  input.checked = checked.value;
  const profile = session.profile;
  if (!profile || !adultTagsVisible(session) || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token || session.profile?.handle !== profile.handle) throw new Error(t("auth.expired"));
    const saved = await setTagUnlocked(props.tag.key, requested, token);
    if (session.profile?.handle !== profile.handle) return;
    session.tagUnlockSaved(profile.handle, saved.key, saved.unlocked);
    emit("saved", saved.unlocked);
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("state.saveFailed");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="tag-unlock" :data-tag-unlock="tag.key">
    <label class="tag-unlock__row">
      <span>{{ $t("settings.content.unlockTag", { tag: tagLabel(tag, locale) }) }}</span>
      <input type="checkbox" role="switch" :checked="checked" :disabled="busy || !adultTagsVisible(session)" @change="change" />
    </label>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.tag-unlock__row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-height: 32px; cursor: pointer; }
input { appearance: none; flex: none; width: 36px; height: 22px; margin: 0; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--surface-2); cursor: pointer; }
input::before { content: ""; display: block; width: 14px; height: 14px; margin: 3px; border-radius: 50%; background: var(--text-2); }
input:checked { border-color: var(--accent); background: var(--accent); }
input:checked::before { transform: translateX(14px); background: var(--surface); }
input:disabled { opacity: .5; cursor: default; }
</style>
