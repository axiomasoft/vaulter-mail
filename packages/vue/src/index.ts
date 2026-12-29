import './style.css';

export { default as Inbox, type ComposeDraftSubmitPayload } from './Inbox.vue';
export { default as EmlViewer } from './EmlViewer.vue';
export {
  createMailClient,
  MailApiError,
  type ApiAttachmentHandle,
  type ApiMailAccount,
  type ApiMailAttachment,
  type ApiMailDraft,
  type ApiMailFolder,
  type ApiMailMessage,
  type ApiMailThread,
  type ApiSaveReceipt,
  type ApiSendOutboxResult,
  type MailClient,
  type MailClientOptions,
  type ProblemDetails,
} from './client.js';
export {
  createMailTranslator,
  MAIL_I18N_MESSAGES,
  type MailLocale,
  type MailMessageCatalog,
  type MailMessageKey,
} from './i18n.js';

export const MAIL_VIEWER_KEY = 'vaulter/mail';
export const MAIL_MIME_TYPES = ['message/rfc822'] as const;
export const MAIL_EXTENSIONS = ['eml'] as const;
