# Vaulter Mail

Enterprise full-stack mail module for **Vaulter Office** (`axiomasoft/vaulter-mail`, `@vaulter/mail-runtime`, `@vaulter/mail-vue`).

## Architecture & Guarantees

- **Strict `@vaulter/host` Manifest**: [contracts/host/v1/module.json](contracts/host/v1/module.json) strictly validates against `@vaulter/host` `validateModuleManifest()`, with extended operational metadata in [contracts/v1/capabilities.json](contracts/v1/capabilities.json) and HTTP API schema in [contracts/http-v1.yaml](contracts/http-v1.yaml).
- **PHP / Laravel / Packman Package (`packages/mail/`, `axiomasoft/vaulter-mail`)**:
  - Registers `MailModule` (`id: 'mail'`, `Activation::Auto`, `tablePrefix: 'v_'`, requires `core`, `drive`, `media`) via `VaulterMailServiceProvider`.
  - Contributes `EmlFileHandler` (`.eml`, `message/rfc822`) to `FileHandler::class` slot (and `vaulter-drive.handlers` tag) and `MailRouteLabelSource` to `RouteLabelSource::class`.
  - Owns 11 tenant-scoped, FK-indexed PostgreSQL/SQLite tables (`v_mail_accounts`, `v_mail_mailboxes`, `v_mail_folders`, `v_mail_cursors`, `v_mail_threads`, `v_mail_messages`, `v_mail_attachments`, `v_mail_attachment_handles`, `v_mail_save_receipts`, `v_mail_drafts`, `v_mail_send_outbox`), with PostgreSQL GIN full-text search on `v_mail_messages`.
  - Never exposes `secret_ref` in API responses; enforces actor-bound handles, monotonic account `epoch`, pre- and post-scan ACL re-checks, workspace-scoped SHA-256 idempotency (`409` on mismatch), verified canonical MIME commits into real Vaulter Drive + Vaulter Media CAS, RFC 9457 `application/problem+json`, `Cache-Control: private, no-store`, and `413` body limits.
  - Opt-in Compose / Reply / Forward drafts (`vaulter-mail.compose_enabled = false` by default) with `If-Match` concurrency, explicit recipient confirmation, and `v_mail_send_outbox` (`pending | unknown_outcome | sent | failed`).
- **Browser-Safe TypeScript Runtime (`packages/runtime/`, `@vaulter/mail-runtime`)**:
  - Zero Node builtins (`node:*` / `Buffer`) in browser entrypoints; pure-TS FIPS 180-4 SHA-256 & Web Crypto tokens.
  - Spec-compliant `parse5` HTML5 sanitizer blocking remote trackers across all tags, scripts, styles, templates, SVGs, prototype-pollution tags, and validating raster inline images.
  - Bounded RFC 5322 / MIME `.eml` parser (`parseEml`) supporting RFC 2047, RFC 2231, `multipart/*`, `base64`/`quoted-printable`, `cid:` inline attachments, and threading keys.
  - Hardened `ReadOnlyMailProvider` with actor-bound handles, per-`(workspaceId, operationId)` in-flight mutex, verified MIME commits, atomic `syncPage`, monotonic epoch, and purge-on-disconnect while preserving confirmed Drive copies & receipts.
- **Vue 3 Package (`packages/vue/`, `@vaulter/mail-vue`)**:
  - `Inbox.vue` (using `PublicMailAccount` without `secretRef`, full i18n, clickable folders, thread grouping, live search, plain-text fallback, `.eml` viewer integration, and opt-in recipient-confirmed compose modal), `EmlViewer.vue`, typed `createMailClient`, and `./style.css`.

## Local Verification

```bash
# PHP quality & tests
composer validate --strict
composer lint:check
composer analyse
composer refactor:check
composer test:types
composer test

# PostgreSQL 18.7 migrations, FK index verification & tests
DB_CONNECTION=pgsql DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=vaulter_mail_test DB_USERNAME=vaulter DB_PASSWORD=vaulter php scripts/ci/migrate.php
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=vaulter PGPASSWORD=vaulter PGDATABASE=vaulter_mail_test psql -v ON_ERROR_STOP=1 -f scripts/ci/unindexed-fks.sql
DB_CONNECTION=pgsql DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=vaulter_mail_test DB_USERNAME=vaulter DB_PASSWORD=vaulter composer test

# Stop-cranes
python3 scripts/ci/engineering-rails.py --root .
python3 scripts/ci/engineering-rails.py --self-test

# Node / TypeScript / Vue
npm run build
npm run typecheck
npm test
npm run test:contract
```
