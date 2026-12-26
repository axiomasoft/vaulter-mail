export type MailLocale = 'en' | 'ru';

export type MailMessageKey =
  | 'mail.inbox'
  | 'mail.readOnly'
  | 'mail.compose'
  | 'mail.reply'
  | 'mail.forward'
  | 'mail.folder'
  | 'mail.folders'
  | 'mail.allFolders'
  | 'mail.thread'
  | 'mail.threads'
  | 'mail.groupByThread'
  | 'mail.message'
  | 'mail.messages'
  | 'mail.searchPlaceholder'
  | 'mail.noMessages'
  | 'mail.from'
  | 'mail.to'
  | 'mail.cc'
  | 'mail.bcc'
  | 'mail.subject'
  | 'mail.body'
  | 'mail.attachment'
  | 'mail.attachments'
  | 'mail.saveToDrive'
  | 'mail.openHtml'
  | 'mail.openPdf'
  | 'mail.copySelection'
  | 'mail.remoteImagesBlocked'
  | 'mail.deletedInProvider'
  | 'mail.unauthorized'
  | 'mail.accountDisconnected'
  | 'mail.disconnectAccount'
  | 'mail.receiptsTitle'
  | 'mail.emlViewerTitle'
  | 'mail.confirmRecipients'
  | 'mail.sendDraft'
  | 'mail.cancel';

export type MailMessageCatalog = Record<MailMessageKey, string>;

export const MAIL_I18N_MESSAGES: Readonly<Record<MailLocale, Readonly<MailMessageCatalog>>> = {
  en: {
    'mail.inbox': 'Mail',
    'mail.readOnly': 'Read-only',
    'mail.compose': 'Compose',
    'mail.reply': 'Reply',
    'mail.forward': 'Forward',
    'mail.folder': 'Folder',
    'mail.folders': 'Folders',
    'mail.allFolders': 'All folders',
    'mail.thread': 'Thread',
    'mail.threads': 'Threads',
    'mail.groupByThread': 'Group by thread',
    'mail.message': 'Message',
    'mail.messages': 'Messages',
    'mail.searchPlaceholder': 'Search messages…',
    'mail.noMessages': 'No messages match the current filter.',
    'mail.from': 'From',
    'mail.to': 'To',
    'mail.cc': 'Cc',
    'mail.bcc': 'Bcc',
    'mail.subject': 'Subject',
    'mail.body': 'Message body',
    'mail.attachment': 'Attachment',
    'mail.attachments': 'Attachments',
    'mail.saveToDrive': 'Save to Drive',
    'mail.openHtml': 'Open isolated HTML preview',
    'mail.openPdf': 'Open PDF (read-only)',
    'mail.copySelection': 'Send text to Office',
    'mail.remoteImagesBlocked': 'Blocked remote images: {count}',
    'mail.deletedInProvider': 'Deleted in mail provider',
    'mail.unauthorized': 'You do not have permission to read this mailbox.',
    'mail.accountDisconnected':
      'Mail account disconnected. Temporary attachment handles were revoked. Previously saved Drive copies remain available.',
    'mail.disconnectAccount': 'Disconnect account',
    'mail.receiptsTitle': 'Independent Drive save receipts',
    'mail.emlViewerTitle': 'EML message viewer (isolated)',
    'mail.confirmRecipients': 'I confirm all recipients ({recipients}) are correct before sending.',
    'mail.sendDraft': 'Send message',
    'mail.cancel': 'Cancel',
  },
  ru: {
    'mail.inbox': 'Почта',
    'mail.readOnly': 'Только чтение',
    'mail.compose': 'Написать',
    'mail.reply': 'Ответить',
    'mail.forward': 'Переслать',
    'mail.folder': 'Папка',
    'mail.folders': 'Папки',
    'mail.allFolders': 'Все папки',
    'mail.thread': 'Цепочка',
    'mail.threads': 'Цепочки',
    'mail.groupByThread': 'Группировать по цепочкам',
    'mail.message': 'Письмо',
    'mail.messages': 'Письма',
    'mail.searchPlaceholder': 'Поиск писем…',
    'mail.noMessages': 'Нет писем, соответствующих фильтру.',
    'mail.from': 'От',
    'mail.to': 'Кому',
    'mail.cc': 'Копия',
    'mail.bcc': 'Скрытая копия',
    'mail.subject': 'Тема',
    'mail.body': 'Текст письма',
    'mail.attachment': 'Вложение',
    'mail.attachments': 'Вложения',
    'mail.saveToDrive': 'Сохранить на диск',
    'mail.openHtml': 'Открыть изолированный HTML',
    'mail.openPdf': 'Открыть PDF (только чтение)',
    'mail.copySelection': 'Передать текст в офис',
    'mail.remoteImagesBlocked': 'Заблокировано удалённых изображений: {count}',
    'mail.deletedInProvider': 'Удалено в почте',
    'mail.unauthorized': 'Недостаточно прав для чтения почтового ящика.',
    'mail.accountDisconnected':
      'Почтовый аккаунт отключён. Временные ссылки на вложения отозваны. Ранее сохранённые копии на диске остаются доступны.',
    'mail.disconnectAccount': 'Отключить аккаунт',
    'mail.receiptsTitle': 'Независимые квитанции сохранения на диск',
    'mail.emlViewerTitle': 'Просмотр письма EML (изолированный режим)',
    'mail.confirmRecipients': 'Подтверждаю корректность всех получателей ({recipients}) перед отправкой.',
    'mail.sendDraft': 'Отправить письмо',
    'mail.cancel': 'Отмена',
  },
};

export function createMailTranslator(
  locale: MailLocale = 'en',
  overrides?: Partial<MailMessageCatalog>,
): (key: MailMessageKey, params?: Record<string, string | number>) => string {
  const base = MAIL_I18N_MESSAGES[locale] ?? MAIL_I18N_MESSAGES.en;
  return (key, params) => {
    let template = overrides?.[key] ?? base[key] ?? key;
    if (params) {
      for (const [paramKey, paramValue] of Object.entries(params)) {
        template = template.replaceAll(`{${paramKey}}`, String(paramValue));
      }
    }
    return template;
  };
}
