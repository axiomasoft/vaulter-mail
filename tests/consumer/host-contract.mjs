import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

const manifestPath = path.join(root, 'contracts/host/v1/module.json');
const pkgPath = path.join(root, 'package.json');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

// 1. Host contract identity & major version (composition.md).
assert.equal(manifest.contractMajor, 1);
assert.equal(manifest.id, 'vaulter/mail');
assert.equal(manifest.viewerKey, 'vaulter/mail');
assert.equal(manifest.name, 'vaulter-mail');
assert.deepEqual(manifest.modes, ['read-only']);
assert.deepEqual(manifest.mimeTypes, ['message/rfc822']);
assert.deepEqual(manifest.mime, ['message/rfc822']);
assert.deepEqual(manifest.extensions, ['eml']);

// 2. Read-only & zero mail send capability.
assert.equal(manifest.capabilities.readOnly, true);
assert.equal(manifest.capabilities.send, false);
assert.equal(manifest.capabilities.remoteImages, false);
assert.equal(manifest.capabilities.separateMailboxCursor, true);
assert.equal(manifest.capabilities.opaqueAttachmentHandle, true);
assert.equal(manifest.capabilities.explicitDriveSave, true);
assert.equal(manifest.capabilities.independentSaveReceipt, true);
assert.equal(manifest.capabilities.htmlViewerKey, 'vaulter/html-source');
assert.equal(manifest.capabilities.pdfViewerKey, 'vaulter/pdf');

// 3. Required & optional ports.
assert.deepEqual(manifest.requiredPorts, ['mail.read', 'session.describe', 'authorization']);
assert.ok(Array.isArray(manifest.optionalPorts));
for (const port of ['drive.save', 'scanner.scan', 'viewer.html', 'viewer.pdf']) {
  assert.ok(manifest.optionalPorts.includes(port), `Missing optional port: ${port}`);
}

// 4. Commands must never include send.
assert.ok(Array.isArray(manifest.commands));
for (const cmd of manifest.commands) {
  assert.equal(typeof cmd.id, 'string');
  assert.ok(!/send/i.test(cmd.id), `Send command is forbidden in EX03: ${cmd.id}`);
}

// 5. Isolation guarantees (HT01 & PF01).
assert.equal(manifest.isolation.sandbox, '');
assert.equal(manifest.isolation.referrerPolicy, 'no-referrer');
assert.equal(manifest.isolation.blockRemoteImages, true);
assert.equal(manifest.isolation.allowScripts, false);
assert.equal(manifest.isolation.allowForms, false);
assert.equal(manifest.isolation.allowNetwork, false);
assert.equal(manifest.isolation.allowIpc, false);
assert.equal(manifest.isolation.htmlViewer, 'vaulter/html-source');
assert.equal(manifest.isolation.pdfViewer, 'vaulter/pdf');

// 6. Lifecycle & independent Drive copy guarantees.
assert.equal(manifest.lifecycle.deleteMessageDeletesDriveCopy, false);
assert.equal(manifest.lifecycle.disconnectAccountDeletesDriveCopy, false);
assert.equal(manifest.lifecycle.disconnectAccountDestroysHandles, true);
assert.equal(manifest.lifecycle.secretStorage, 'host-reference-only');

// 7. No executable strings or remote URLs in manifest (composition.md).
const rawManifest = JSON.stringify(manifest);
assert.ok(!/https?:\/\//i.test(rawManifest), 'Manifest must not contain remote URLs');
assert.ok(!/\beval\s*\(|new\s+Function/i.test(rawManifest), 'Manifest must not contain executable strings');

// 8. Package exports point to existing files.
assert.ok(pkg.exports && typeof pkg.exports === 'object');
for (const [subpath, target] of Object.entries(pkg.exports)) {
  const fullTarget = path.join(root, String(target));
  assert.ok(fs.existsSync(fullTarget), `Export "${subpath}" target does not exist: ${target}`);
}

// 9. Locale keys present.
assert.ok(Array.isArray(manifest.localeKeys) && manifest.localeKeys.length > 0);

console.log(`host-contract: OK (${manifest.id} v${manifest.schemaVersion})`);
