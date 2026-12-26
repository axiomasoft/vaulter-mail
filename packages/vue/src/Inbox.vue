<script setup lang="ts">
import { computed, ref } from 'vue';
import type {
  AttachmentMetadata,
  Folder,
  MailMessage,
  PublicMailAccount,
  SaveReceipt,
} from '@vaulter/mail-runtime';
import EmlViewer from './EmlViewer.vue';
import {
  createMailTranslator,
  type MailLocale,
  type MailMessageCatalog,
} from './i18n.js';

export interface ComposeDraftSubmitPayload {
  mode: 'compose' | 'reply' | 'forward';
  inReplyToMessageKey: string | null;
  to: string[];
  cc: string[];
  subject: string;
  textBody: string;
  confirmedRecipients: string[];
}

const props = withDefaults(
  defineProps<{
    account: PublicMailAccount | null;
    folders: Folder[];
    messages: MailMessage[];
    attachments: AttachmentMetadata[];
    selectedMessageKey: string | null;
    selectedFolderKey?: string | null;
    receipts: SaveReceipt[];
    authorized: boolean;
    allowDriveSave?: boolean;
    composeEnabled?: boolean;
    emlSource?: string | Uint8Array | null;
    locale?: MailLocale;
    i18nMessages?: Partial<MailMessageCatalog>;
  }>(),
  {
    selectedFolderKey: null,
    allowDriveSave: true,
    composeEnabled: false,
    emlSource: null,
    locale: 'en',
  },
);

const emit = defineEmits<{
  (e: 'select-folder', folderKey: string | null): void;
  (e: 'select-message', messageKey: string): void;
  (e: 'search-change', query: string): void;
  (e: 'open-html', messageKey: string): void;
  (e: 'open-pdf', messageKey: string, providerAttachmentId: string): void;
  (e: 'save-attachment', messageKey: string, providerAttachmentId: string): void;
  (e: 'copy-selection', messageKey: string, selectedText: string): void;
  (e: 'disconnect-account', accountId: string): void;
  (e: 'send-draft', payload: ComposeDraftSubmitPayload): void;
}>();

const t = computed(() => createMailTranslator(props.locale, props.i18nMessages));

const activeFolderKey = ref<string | null>(props.selectedFolderKey);
const searchQuery = ref('');
const groupByThread = ref(false);

const composeOpen = ref(false);
const composeMode = ref<'compose' | 'reply' | 'forward'>('compose');
const composeReplyKey = ref<string | null>(null);
const composeTo = ref('');
const composeCc = ref('');
const composeSubject = ref('');
const composeBody = ref('');
const recipientsConfirmed = ref(false);

const isAccountActive = computed(() => props.account?.status === 'active');

const effectiveFolderKey = computed(() => props.selectedFolderKey ?? activeFolderKey.value);

const filteredMessages = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return props.messages.filter((msg) => {
    if (effectiveFolderKey.value && msg.folderKey !== effectiveFolderKey.value) {
      return false;
    }
    if (q !== '') {
      const hay = `${msg.subject}\n${msg.from}\n${msg.textBody}`.toLowerCase();
      return hay.includes(q);
    }
    return true;
  });
});

interface ThreadGroup {
  threadKey: string;
  subject: string;
  latestMessage: MailMessage;
  messages: MailMessage[];
}

const groupedThreads = computed<ThreadGroup[]>(() => {
  const map = new Map<string, ThreadGroup>();
  for (const msg of filteredMessages.value) {
    const existing = map.get(msg.threadKey);
    if (!existing) {
      map.set(msg.threadKey, {
        threadKey: msg.threadKey,
        subject: msg.subject,
        latestMessage: msg,
        messages: [msg],
      });
    } else {
      existing.messages.push(msg);
      if (msg.sentAt > existing.latestMessage.sentAt) {
        existing.latestMessage = msg;
      }
    }
  }
  return Array.from(map.values());
});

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

const hasSanitizedHtml = computed(
  () => (selectedMessage.value?.htmlPreview.html.trim().length ?? 0) > 0,
);

const blockedImageCount = computed(
  () => selectedMessage.value?.htmlPreview.blockedRemoteImages.length ?? 0,
);

const canSaveAttachments = computed(
  () => props.authorized && isAccountActive.value && props.allowDriveSave !== false,
);

const parsedComposeRecipients = computed(() => {
  const split = (raw: string) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  const to = split(composeTo.value);
  const cc = split(composeCc.value);
  const all = Array.from(new Set([...to, ...cc]));
  return { to, cc, all };
});

function selectFolder(folderKey: string | null): void {
  activeFolderKey.value = folderKey;
  emit('select-folder', folderKey);
}

function onSearchInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  searchQuery.value = target.value;
  emit('search-change', target.value);
}

function isPdfAttachment(att: AttachmentMetadata): boolean {
  return (
    att.declaredMimeType === 'application/pdf' || att.filename.toLowerCase().endsWith('.pdf')
  );
}

function openCompose(mode: 'compose' | 'reply' | 'forward'): void {
  if (!props.composeEnabled) {
    return;
  }
  composeMode.value = mode;
  recipientsConfirmed.value = false;
  if (mode === 'reply' && selectedMessage.value) {
    composeReplyKey.value = selectedMessage.value.key;
    composeTo.value = selectedMessage.value.from;
    composeCc.value = '';
    composeSubject.value = selectedMessage.value.subject.startsWith('Re:')
      ? selectedMessage.value.subject
      : `Re: ${selectedMessage.value.subject}`;
    composeBody.value = '';
  } else if (mode === 'forward' && selectedMessage.value) {
    composeReplyKey.value = selectedMessage.value.key;
    composeTo.value = '';
    composeCc.value = '';
    composeSubject.value = selectedMessage.value.subject.startsWith('Fwd:')
      ? selectedMessage.value.subject
      : `Fwd: ${selectedMessage.value.subject}`;
    composeBody.value = `\n\n--- ${selectedMessage.value.from} ---\n${selectedMessage.value.textBody}`;
  } else {
    composeReplyKey.value = null;
    composeTo.value = '';
    composeCc.value = '';
    composeSubject.value = '';
    composeBody.value = '';
  }
  composeOpen.value = true;
}

function submitDraft(): void {
  if (!props.composeEnabled || !recipientsConfirmed.value) {
    return;
  }
  const { to, cc, all } = parsedComposeRecipients.value;
  if (all.length === 0) {
    return;
  }
  emit('send-draft', {
    mode: composeMode.value,
    inReplyToMessageKey: composeReplyKey.value,
    to,
    cc,
    subject: composeSubject.value,
    textBody: composeBody.value,
    confirmedRecipients: all,
  });
  composeOpen.value = false;
}
</script>

<template>
  <section
    class="vaulter-mail-inbox"
    data-viewer-key="vaulter/mail"
    :data-mode="composeEnabled ? 'compose-opt-in' : 'read-only'"
  >
    <header class="vaulter-mail-header">
      <div>
        <h2>
          {{ t('mail.inbox') }}
          <small v-if="!composeEnabled">({{ t('mail.readOnly') }})</small>
        </h2>
        <span v-if="account" class="vaulter-mail-account">
          {{ account.displayName }} · {{ account.address }}
        </span>
      </div>

      <div class="vaulter-mail-header-actions">
        <button
          v-if="composeEnabled && authorized && isAccountActive"
          type="button"
          data-testid="compose-btn"
          @click="openCompose('compose')"
        >
          {{ t('mail.compose') }}
        </button>
        <button
          v-if="account && isAccountActive"
          type="button"
          data-testid="disconnect-btn"
          @click="emit('disconnect-account', account.id)"
        >
          {{ t('mail.disconnectAccount') }}
        </button>
      </div>
    </header>

    <EmlViewer
      v-if="emlSource"
      :source="emlSource"
      :locale="locale"
      :messages="i18nMessages"
      :allow-drive-save="allowDriveSave"
    />

    <div v-else-if="!authorized" class="vaulter-mail-denied" role="alert">
      {{ t('mail.unauthorized') }}
    </div>

    <template v-else>
      <div v-if="account && !isAccountActive" class="vaulter-mail-banner" role="status">
        {{ t('mail.accountDisconnected') }}
      </div>

      <div v-if="isAccountActive" class="vaulter-mail-toolbar">
        <input
          type="search"
          class="vaulter-mail-search"
          :value="searchQuery"
          :placeholder="t('mail.searchPlaceholder')"
          :aria-label="t('mail.searchPlaceholder')"
          @input="onSearchInput"
        />
        <label>
          <input v-model="groupByThread" type="checkbox" />
          {{ t('mail.groupByThread') }}
        </label>
      </div>

      <div class="vaulter-mail-layout">
        <nav
          v-if="isAccountActive"
          class="vaulter-mail-folders"
          :aria-label="t('mail.folders')"
        >
          <ul>
            <li>
              <button
                type="button"
                class="vaulter-mail-folder-btn"
                :aria-current="effectiveFolderKey === null ? 'true' : 'false'"
                @click="selectFolder(null)"
              >
                {{ t('mail.allFolders') }}
              </button>
            </li>
            <li v-for="folder in folders" :key="folder.key">
              <button
                type="button"
                class="vaulter-mail-folder-btn"
                :aria-current="effectiveFolderKey === folder.key ? 'true' : 'false'"
                @click="selectFolder(folder.key)"
              >
                {{ folder.name }}
              </button>
            </li>
          </ul>
        </nav>

        <aside
          v-if="isAccountActive"
          class="vaulter-mail-list"
          :aria-label="groupByThread ? t('mail.threads') : t('mail.messages')"
        >
          <p v-if="filteredMessages.length === 0">{{ t('mail.noMessages') }}</p>

          <ul v-else-if="groupByThread">
            <li v-for="group in groupedThreads" :key="group.threadKey">
              <button
                type="button"
                class="vaulter-mail-msg-btn"
                :aria-pressed="group.latestMessage.key === selectedMessageKey"
                @click="emit('select-message', group.latestMessage.key)"
              >
                <strong>{{ group.subject }} ({{ group.messages.length }})</strong>
                <span>{{ group.latestMessage.from }}</span>
              </button>
            </li>
          </ul>

          <ul v-else>
            <li v-for="msg in filteredMessages" :key="msg.key">
              <button
                type="button"
                class="vaulter-mail-msg-btn"
                :aria-pressed="msg.key === selectedMessageKey"
                @click="emit('select-message', msg.key)"
              >
                <strong>{{ msg.subject }}</strong>
                <span>{{ msg.from }}</span>
                <em v-if="msg.deletedInProvider">{{ t('mail.deletedInProvider') }}</em>
              </button>
            </li>
          </ul>
        </aside>

        <article v-if="isAccountActive && selectedMessage" class="vaulter-mail-detail">
          <h3>{{ selectedMessage.subject }}</h3>
          <p class="vaulter-mail-meta">
            {{ t('mail.from') }}: {{ selectedMessage.from }} · {{ selectedMessage.sentAt }}
          </p>

          <div v-if="blockedImageCount > 0" class="vaulter-mail-privacy" role="status">
            {{ t('mail.remoteImagesBlocked', { count: blockedImageCount }) }}
          </div>

          <iframe
            v-if="hasSanitizedHtml"
            class="vaulter-mail-iframe"
            sandbox=""
            referrerpolicy="no-referrer"
            :srcdoc="selectedMessage.htmlPreview.viewerHandoff.srcDoc"
            :title="t('mail.openHtml')"
          />
          <pre v-else class="vaulter-mail-plaintext">{{ selectedMessage.textBody }}</pre>

          <div class="vaulter-mail-actions">
            <button type="button" @click="emit('open-html', selectedMessage.key)">
              {{ t('mail.openHtml') }}
            </button>
            <button
              v-if="selectedMessage.textBody"
              type="button"
              @click="emit('copy-selection', selectedMessage.key, selectedMessage.textBody)"
            >
              {{ t('mail.copySelection') }}
            </button>
            <button
              v-if="composeEnabled"
              type="button"
              data-testid="reply-btn"
              @click="openCompose('reply')"
            >
              {{ t('mail.reply') }}
            </button>
            <button
              v-if="composeEnabled"
              type="button"
              data-testid="forward-btn"
              @click="openCompose('forward')"
            >
              {{ t('mail.forward') }}
            </button>
          </div>

          <section v-if="selectedAttachments.length > 0" class="vaulter-mail-attachments">
            <h4>{{ t('mail.attachments') }}</h4>
            <ul>
              <li v-for="att in selectedAttachments" :key="att.key">
                <span>{{ att.filename }} ({{ att.declaredMimeType }}, {{ att.sizeBytes }} B)</span>
                <button
                  v-if="isPdfAttachment(att)"
                  type="button"
                  :disabled="selectedMessage.deletedInProvider"
                  @click="emit('open-pdf', selectedMessage.key, att.providerAttachmentId)"
                >
                  {{ t('mail.openPdf') }}
                </button>
                <button
                  type="button"
                  :disabled="!canSaveAttachments || selectedMessage.deletedInProvider"
                  @click="emit('save-attachment', selectedMessage.key, att.providerAttachmentId)"
                >
                  {{ t('mail.saveToDrive') }}
                </button>
              </li>
            </ul>
          </section>
        </article>
      </div>

      <section
        v-if="receipts.length > 0"
        class="vaulter-mail-receipts"
        :aria-label="t('mail.receiptsTitle')"
      >
        <h4>{{ t('mail.receiptsTitle') }}</h4>
        <ul>
          <li v-for="rcpt in receipts" :key="rcpt.receiptId">
            <strong>{{ rcpt.filename }}</strong> — {{ rcpt.status }}
            <span v-if="rcpt.driveObjectId"> ({{ rcpt.driveObjectId }})</span>
            <span v-if="rcpt.errorCode"> ({{ rcpt.errorCode }})</span>
          </li>
        </ul>
      </section>
    </template>

    <div v-if="composeEnabled && composeOpen" class="vaulter-mail-modal-backdrop" role="dialog" aria-modal="true">
      <div class="vaulter-mail-modal">
        <h3>{{ t(composeMode === 'reply' ? 'mail.reply' : composeMode === 'forward' ? 'mail.forward' : 'mail.compose') }}</h3>
        <label class="vaulter-mail-field">
          <span>{{ t('mail.to') }}</span>
          <input v-model="composeTo" type="text" data-testid="compose-to" />
        </label>
        <label class="vaulter-mail-field">
          <span>{{ t('mail.cc') }}</span>
          <input v-model="composeCc" type="text" data-testid="compose-cc" />
        </label>
        <label class="vaulter-mail-field">
          <span>{{ t('mail.subject') }}</span>
          <input v-model="composeSubject" type="text" data-testid="compose-subject" />
        </label>
        <label class="vaulter-mail-field">
          <span>{{ t('mail.body') }}</span>
          <textarea v-model="composeBody" rows="6" data-testid="compose-body" />
        </label>
        <label v-if="parsedComposeRecipients.all.length > 0">
          <input v-model="recipientsConfirmed" type="checkbox" data-testid="confirm-recipients" />
          {{ t('mail.confirmRecipients', { recipients: parsedComposeRecipients.all.join(', ') }) }}
        </label>
        <div class="vaulter-mail-actions">
          <button
            type="button"
            data-testid="send-draft-btn"
            :disabled="!recipientsConfirmed || parsedComposeRecipients.all.length === 0"
            @click="submitDraft"
          >
            {{ t('mail.sendDraft') }}
          </button>
          <button type="button" @click="composeOpen = false">
            {{ t('mail.cancel') }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
