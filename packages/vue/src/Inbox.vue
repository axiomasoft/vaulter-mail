<script setup lang="ts">
import { computed } from 'vue';
import type {
  AttachmentMetadata,
  Folder,
  MailAccount,
  MailMessage,
  SaveReceipt,
} from '../../runtime/src/index.ts';

const props = defineProps<{
  account: MailAccount | null;
  folders: Folder[];
  messages: MailMessage[];
  attachments: AttachmentMetadata[];
  selectedMessageKey: string | null;
  receipts: SaveReceipt[];
  authorized: boolean;
  allowDriveSave?: boolean;
}>();

const emit = defineEmits<{
  (e: 'select-message', messageKey: string): void;
  (e: 'open-html', messageKey: string): void;
  (e: 'open-pdf', messageKey: string, providerAttachmentId: string): void;
  (e: 'save-attachment', messageKey: string, providerAttachmentId: string): void;
  (e: 'copy-selection', messageKey: string, selectedText: string): void;
  (e: 'disconnect-account', accountId: string): void;
}>();

const isAccountActive = computed(() => props.account?.status === 'active');

const selectedMessage = computed(
  () => props.messages.find((msg) => msg.key === props.selectedMessageKey) ?? null,
);

const selectedAttachments = computed(() => {
  if (!selectedMessage.value) {
    return [];
  }
  const keySet = new Set(selectedMessage.value.attachmentKeys);
  return props.attachments.filter((att) => keySet.has(att.key));
});

const blockedImageCount = computed(
  () => selectedMessage.value?.htmlPreview.blockedRemoteImages.length ?? 0,
);

const canSaveAttachments = computed(
  () => props.authorized && isAccountActive.value && props.allowDriveSave !== false,
);

function isPdfAttachment(att: AttachmentMetadata): boolean {
  return (
    att.declaredMimeType === 'application/pdf' || att.filename.toLowerCase().endsWith('.pdf')
  );
}
</script>

<template>
  <section class="vaulter-mail-inbox" data-viewer-key="vaulter/mail" data-mode="read-only">
    <header class="vaulter-mail-header">
      <h2>Почта (только чтение)</h2>
      <span v-if="account" class="vaulter-mail-account">
        {{ account.displayName }} · {{ account.address }}
      </span>
      <button
        v-if="account && isAccountActive"
        type="button"
        @click="emit('disconnect-account', account.id)"
      >
        Отключить аккаунт
      </button>
    </header>

    <div v-if="!authorized" class="vaulter-mail-denied" role="alert">
      Недостаточно прав для чтения почтового ящика.
    </div>

    <div v-else class="vaulter-mail-layout">
      <div v-if="account && !isAccountActive" class="vaulter-mail-banner" role="status">
        Почтовый аккаунт отключён. Временные ссылки на вложения отозваны. Ранее сохранённые
        копии на диске остаются доступны.
      </div>

      <nav v-if="isAccountActive" class="vaulter-mail-folders" aria-label="Папки">
        <ul>
          <li v-for="folder in folders" :key="folder.key">
            {{ folder.name }}
          </li>
        </ul>
      </nav>

      <aside v-if="isAccountActive" class="vaulter-mail-list" aria-label="Письма">
        <ul>
          <li v-for="msg in messages" :key="msg.key">
            <button
              type="button"
              :aria-pressed="msg.key === selectedMessageKey"
              @click="emit('select-message', msg.key)"
            >
              <strong>{{ msg.subject }}</strong>
              <span>{{ msg.from }}</span>
              <em v-if="msg.deletedInProvider">удалено в почте</em>
            </button>
          </li>
        </ul>
      </aside>

      <article v-if="isAccountActive && selectedMessage" class="vaulter-mail-detail">
        <h3>{{ selectedMessage.subject }}</h3>
        <p class="vaulter-mail-meta">От: {{ selectedMessage.from }} · {{ selectedMessage.sentAt }}</p>

        <div v-if="blockedImageCount > 0" class="vaulter-mail-privacy" role="status">
          Заблокировано удалённых изображений: {{ blockedImageCount }}.
        </div>

        <iframe
          sandbox=""
          referrerpolicy="no-referrer"
          :srcdoc="selectedMessage.htmlPreview.viewerHandoff.srcDoc"
          title="Изолированный просмотр письма (HT01)"
        />

        <div class="vaulter-mail-actions">
          <button type="button" @click="emit('open-html', selectedMessage.key)">
            Открыть в режиме HTML (HT01)
          </button>
          <button
            v-if="selectedMessage.textBody"
            type="button"
            @click="emit('copy-selection', selectedMessage.key, selectedMessage.textBody)"
          >
            Передать текст в офис
          </button>
        </div>

        <section v-if="selectedAttachments.length > 0" class="vaulter-mail-attachments">
          <h4>Вложения</h4>
          <ul>
            <li v-for="att in selectedAttachments" :key="att.key">
              <span>{{ att.filename }} ({{ att.declaredMimeType }}, {{ att.sizeBytes }} Б)</span>
              <button
                v-if="isPdfAttachment(att)"
                type="button"
                :disabled="selectedMessage.deletedInProvider"
                @click="emit('open-pdf', selectedMessage.key, att.providerAttachmentId)"
              >
                Открыть PDF (PF01)
              </button>
              <button
                type="button"
                :disabled="!canSaveAttachments || selectedMessage.deletedInProvider"
                @click="emit('save-attachment', selectedMessage.key, att.providerAttachmentId)"
              >
                Сохранить на диск
              </button>
            </li>
          </ul>
        </section>
      </article>

      <section v-if="receipts.length > 0" class="vaulter-mail-receipts" aria-label="Квитанции сохранения">
        <h4>Независимые квитанции сохранения на диск</h4>
        <ul>
          <li v-for="rcpt in receipts" :key="rcpt.receiptId">
            <strong>{{ rcpt.filename }}</strong> — статус: {{ rcpt.status }}
            <span v-if="rcpt.driveObjectId"> (объект: {{ rcpt.driveObjectId }})</span>
            <span v-if="rcpt.errorCode"> ({{ rcpt.errorCode }})</span>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
