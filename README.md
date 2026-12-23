# vaulter-mail (EX03)

Самостоятельное почтовое приложение Vaulter Office (первый прототип — **только чтение**, без отправки писем).

## Границы модуля

- Контракт хоста: [contracts/host/v1/module.json](contracts/host/v1/module.json) (`id: "vaulter/mail"`, `contractMajor: 1`, `modes: ["read-only"]`, `capabilities.send: false`).
- Раздельная модель сущностей: `MailAccount` (со ссылкой `secretRef`, без сырых секретов), `Mailbox`, `Folder`, `MailCursor`, `Thread`, `Message`, `Attachment`, `AttachmentHandle`.
- Композитный ключ письма включает `accountId` и стабильный `providerMessageId` без риска коллизий разделителей (`makeMessageKey`).
- Отдельный курсор почтового провайдера на каждый `mailbox` — повторная синхронизация страницы не дублирует письма, треды и вложения.
- HTML-письма открываются через ограниченный режим `vaulter/html-source` (HT01) с полной блокировкой удалённых изображений, скриптов, форм, `iframe`, стилей и обработчиков событий.
- PDF-вложения проверяются по сигнатуре `%PDF-` и передаются в `vaulter/pdf` (PF01) в режиме `read-only` без активного содержимого и через временный непрозрачный handle.
- Явная команда «Сохранить на диск» (`saveAttachmentToDrive`) проходит проверку источника (сигнатура, MIME, размер, SHA-256), сканирование, проверку прав назначения (до старта и перед фиксацией) и сохраняет **независимый** объект Drive и отдельную квитанцию `SaveReceipt` (идемпотентно по `operationId`).
- Отключение почтового аккаунта или удаление письма уничтожает временные handle вложений и прерывает незавершённые передачи, но **не удаляет** ранее подтверждённые копии в Drive и их квитанции.
- Отправка писем отсутствует и требует отдельной следующей карточки с подтверждением получателей, статусом неизвестного исхода и запретом слепого повтора.

## Структура

- `contracts/host/v1/module.json` — манифест хоста v1.
- `packages/runtime/src/messages.ts` — ключи, типы, санитизация HTML и блокировка удалённых изображений, определение PDF/MIME, handoff в HT01/PF01/Office.
- `packages/runtime/src/provider.ts` — read-only провайдер, отдельный курсор mailbox, непрозрачные handle вложений, конвейер сохранения в Drive с отдельной квитанцией, отключение аккаунта и откат.
- `packages/runtime/src/index.ts` — точка входа runtime.
- `packages/vue/src/Inbox.vue` — изолированный Vue 3 компонент входящих (без `v-html`, без кнопки отправки).
- `packages/vue/src/index.ts` — точка входа Vue.
- `tests/attachment.test.ts` — проверки приёмки (`node:test`).
- `tests/consumer/host-contract.mjs` — проверка контракта манифеста и экспортов.

## Проверки

```bash
npm ci
node --test tests/attachment.test.ts
node tests/consumer/host-contract.mjs
```

`npm test -- tests/attachment.test.ts` также запускает `node --test tests/attachment.test.ts`.
В этом прототипе runtime-зависимости отсутствуют; `vitest`, `vue` и `vue-tsc` не включены в `package-lock.json`, поэтому тесты выполняются напрямую через встроенный TypeScript strip-types в Node.js. Сборка и монтирование `Inbox.vue` выполняются хост-приложением с Vue 3.5+.

## Откат

Вызвать `revokeMailIntegration()` (или отозвать регистрацию модуля `vaulter/mail` в хосте): почтовые аккаунты и временные handle отзываются, ранее сохранённые пользовательские объекты Drive и их квитанции остаются нетронутыми.
