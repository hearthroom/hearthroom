<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ModerationSettings } from '../../../shared/moderation-settings';
import { readTalkExample } from '@/lib/role-draft';

const props = defineProps<{ settings: ModerationSettings }>();
const { t } = useI18n();
const none = computed(() => t('moderation.settingsNone'));
const fields = computed(() => {
  const s = props.settings, doc = s.document;
  const turns = readTalkExample(doc.talkExample);
  return [
    ['editor.name', doc.roleName], ['reviewV2.diff.field.userName', doc.userName],
    ['editor.summary', doc.roleDesc], ['reviewV2.diff.field.type', doc.roleType],
    ['settings.persona.sex', doc.roleSex], ['card.language', doc.language],
    ['reviewV2.diff.field.speech', doc.roleSpeech], ['editor.detail', doc.roleDetailDesc],
    ['editor.contract', doc.roleOutputContract], ['editor.jailbreak', doc.customInstructions],
    ['editor.welcome', s.greetings.welcome], ['editor.alternates', s.greetings.alternates?.join('\n\n')],
    ['editor.prologue', s.greetings.prologue?.join('\n')],
    ['editor.talkExample', turns.length ? turns.map(turn =>
      t(turn.roleType === 'user' ? 'editor.talkExample.user' : 'editor.talkExample.ai') + '\n' + turn.content
    ).join('\n\n') : doc.talkExample === '[]' ? '' : doc.talkExample],
    ['editor.opening.mode', s.openingMode], ['editor.openingPage', s.openingPage],
    ['reviewV2.diff.field.pageMode', s.pageMode], ['reviewV2.diff.field.mountTrigger', s.mountTrigger],
    ['reviewV2.diff.field.mountLayer', s.mountLayer], ['editor.cardCss.title', s.cardCss],
  ];
});
const count = computed(() => props.settings.worldbooks.reduce((n, book) => n + book.entries.length, 0));
</script>

<template>
  <p class="notice" role="status">{{ t('moderation.settingsHint') }}</p>
  <details v-for="[label, value] in fields" :key="label" open>
    <summary>{{ t(label) }}</summary>
    <p v-if="label==='editor.openingPage' && settings.openingPageTruncated" class="notice">{{ t('review.openingPage.tooLargeNoPlay') }}</p>
    <pre>{{ value || none }}</pre>
  </details>
  <details open>
    <summary>{{ t('editor.section.world') }} <span class="chip">{{ settings.world?.characters.length ?? 0 }}</span></summary>
    <template v-if="settings.world">
      <p>{{ t('editor.world.maxSpeakers') }} · {{ settings.world.maxSpeakers }}</p>
      <p>{{ t('editor.world.strictness') }} · {{ settings.world.strictness || none }}</p>
      <details v-for="(character,i) in settings.world.characters" :key="i">
        <summary>{{ character.name || none }}</summary>
        <p>{{ t('settings.persona.sex') }} · {{ character.sex || none }}</p>
        <strong>{{ t('editor.world.char.profile') }}</strong><pre>{{ character.profile || none }}</pre>
        <strong>{{ t('editor.world.char.description') }}</strong><pre>{{ character.description || none }}</pre>
      </details>
    </template>
    <p v-else>{{ none }}</p>
  </details>
  <details open>
    <summary>{{ t('editor.section.worldbook') }} <span class="chip">{{ count }}</span></summary>
    <p v-if="!settings.worldbooks.length">{{ none }}</p>
    <section v-for="(book,i) in settings.worldbooks" :key="i">
      <strong>{{ book.name || none }}</strong><pre>{{ book.description || none }}</pre>
      <details v-for="(entry,j) in book.entries" :key="j">
        <summary>{{ entry.name || none }}
          <span v-if="entry.isEnabled===false" class="chip">{{ t('review.entry.disabled') }}</span>
          <span v-if="entry.isConstant" class="chip">{{ t('review.entry.constant') }}</span>
        </summary>
        <p>{{ t('wb.entry.keywords') }} · {{ entry.keywords?.join(', ') || none }}</p>
        <p>{{ t('wb.entry.secondary') }} · {{ entry.secondaryKeywords?.join(', ') || none }}</p>
        <p>{{ t('wb.entry.category') }} · {{ entry.category || none }}</p>
        <p>{{ t('wb.entry.trigger') }} · {{ entry.triggerRegion || none }}</p>
        <pre>{{ entry.content || none }}</pre>
      </details>
    </section>
  </details>
  <details open>
    <summary>{{ t('editor.rules') }} <span class="chip">{{ settings.rules.length }}</span></summary>
    <p v-if="!settings.rules.length">{{ none }}</p>
    <details v-for="(rule,i) in settings.rules" :key="i">
      <summary>{{ rule.name || none }} <span v-if="!rule.enabled" class="chip">{{ t('review.entry.disabled') }}</span></summary>
      <p>{{ t('regex.rule.targets') }} · {{ rule.targets.join(', ') || none }}</p>
      <strong>{{ t('regex.rule.find') }}</strong><pre>{{ rule.find || none }}</pre>
      <strong>{{ t('regex.rule.replace') }}</strong><pre>{{ rule.replace || none }}</pre>
    </details>
  </details>
</template>

<style scoped>
details { border-top: 1px solid var(--line); overflow-wrap: anywhere; }
details details { margin-inline-start: var(--s-3); }
summary { cursor: pointer; font-weight: 600; min-height: var(--h-sm); padding-block: var(--s-2); }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: 0 0 var(--s-3); }
p { color: var(--text-2); }
@media (max-width: 760px) { summary { min-height: var(--h-lg); } }
</style>
