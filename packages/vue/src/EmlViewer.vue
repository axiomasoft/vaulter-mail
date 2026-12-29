<script setup lang="ts">
import { computed } from 'vue';
import {
  parseEml,
  type ParsedEmlAttachment,
  type ParsedEmlMessage,
} from '@vaulter/mail-runtime';
import {
  createMailTranslator,
  type MailLocale,
  type MailMessageCatalog,
} from './i18n.js';

const props = withDefaults(
  defineProps<{
    source: string | Uint8Array;
    locale?: MailLocale;
    messages?: Partial<MailMessageCatalog>;
    allowDriveSave?: boolean;
  }>(),
  {
    locale: 'en',
    allowDriveSave: true,
  },
);

const emit = defineEmits<{
  (e: 'open-pdf', attachment: ParsedEmlAttachment): void;
  (e: 'save-attachment', attachment: ParsedEmlAttachment): void;
}>();

const t = computed(() => createMailTranslator(props.locale, props.messages));

const parsed = computed<ParsedEmlMessage | null>(() => {
  try {
    return parseEml(props.source);
  } catch {
    return null;
  }
});

const hasSanitizedHtml = computed(
  () => (parsed.value?.htmlPreview.html.trim().length ?? 0) > 0,
);

function isPdf(att: ParsedEmlAttachment): boolean {
  return (
    att.declaredMimeType === 'application/pdf' ||
    att.filename.toLowerCase().endsWith('.pdf')
  );
}
</script>

<template>
  <section class="vaulter-mail-eml" data-viewer-key="vaulter/mail" data-mode="read-only">
    <header class="vaulter-mail-header">
      <h3>{{ parsed?.subject || t('mail.emlViewerTitle') }}</h3>
      <span v-if="parsed?.date" class="vaulter-mail-meta">{{ parsed.date }}</span>
    </header>

    <div v-if="parsed" class="vaulter-mail-detail">
      <p class="vaulter-mail-meta">
        <strong>{{ t('mail.from') }}:</strong> {{ parsed.from }}
      </p>
      <p v-if="parsed.to.length > 0" class="vaulter-mail-meta">
        <strong>{{ t('mail.to') }}:</strong> {{ parsed.to.join(', ') }}
      </p>
      <p v-if="parsed.cc.length > 0" class="vaulter-mail-meta">
        <strong>{{ t('mail.cc') }}:</strong> {{ parsed.cc.join(', ') }}
      </p>

      <div
        v-if="parsed.htmlPreview.blockedRemoteImages.length > 0"
        class="vaulter-mail-privacy"
        role="status"
      >
        {{ t('mail.remoteImagesBlocked', { count: parsed.htmlPreview.blockedRemoteImages.length }) }}
      </div>

      <iframe
        v-if="hasSanitizedHtml"
        class="vaulter-mail-iframe"
        sandbox=""
        referrerpolicy="no-referrer"
        :srcdoc="parsed.htmlPreview.viewerHandoff.srcDoc"
        :title="t('mail.emlViewerTitle')"
      />
      <pre v-else class="vaulter-mail-plaintext">{{ parsed.textBody }}</pre>

      <section v-if="parsed.attachments.length > 0" class="vaulter-mail-attachments">
        <h4>{{ t('mail.attachments') }}</h4>
        <ul>
          <li v-for="att in parsed.attachments" :key="att.id">
            <span>{{ att.filename }} ({{ att.declaredMimeType }}, {{ att.sizeBytes }} B)</span>
            <button v-if="isPdf(att)" type="button" @click="emit('open-pdf', att)">
              {{ t('mail.openPdf') }}
            </button>
            <button
              v-if="allowDriveSave"
              type="button"
              @click="emit('save-attachment', att)"
            >
              {{ t('mail.saveToDrive') }}
            </button>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
