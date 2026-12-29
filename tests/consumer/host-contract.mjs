import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

const manifestPath = path.join(root, 'contracts/host/v1/module.json');
const capabilitiesPath = path.join(root, 'contracts/v1/capabilities.json');
const openapiPath = path.join(root, 'contracts/http-v1.yaml');
const pkgPath = path.join(root, 'package.json');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const capabilities = JSON.parse(fs.readFileSync(capabilitiesPath, 'utf8'));
const openapi = fs.readFileSync(openapiPath, 'utf8');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

// 1. Strict @vaulter/host validateModuleManifest rules (vaulter/packages/host/src/manifest.ts).
const ALLOWED_MANIFEST_KEYS = new Set([
  'id',
  'version',
  'hostProtocolMajor',
  'dependencies',
  'handlers',
  'capabilities',
  'title',
]);
const FORBIDDEN_CODE_KEYS = new Set([
  'script',
  'code',
  'eval',
  'moduleUrl',
  'remoteEntry',
  'cdnUrl',
  'importUrl',
  'loaderUrl',
  'function',
  'html',
]);
const MODULE_ID_RE = /^[a-z0-9][a-z0-9._/-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_URL_RE = /^\s*(?:https?:|data:|javascript:|blob:|vbscript:)/i;

for (const key of Object.keys(manifest)) {
  assert.ok(!FORBIDDEN_CODE_KEYS.has(key), `Forbidden key in manifest: ${key}`);
  assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `Unknown key in manifest (fails @vaulter/host validateModuleManifest): ${key}`);
}

assert.equal(manifest.id, 'vaulter/mail');
assert.match(manifest.id, MODULE_ID_RE);
assert.match(manifest.version, SEMVER_RE);
assert.equal(manifest.hostProtocolMajor, 1);
assert.equal(typeof manifest.title, 'string');
assert.ok(manifest.title.length > 0);
assert.ok(Array.isArray(manifest.dependencies));
for (const dep of manifest.dependencies) {
  assert.match(dep.id, MODULE_ID_RE);
  for (const k of Object.keys(dep)) {
    assert.ok(k === 'id' || k === 'optional', `Unknown dependency key: ${k}`);
  }
}
assert.deepEqual(manifest.handlers, ['vaulter/mail']);
assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.every((c) => typeof c === 'string' && c.length > 0));
assert.ok(manifest.capabilities.includes('mail.read'));
assert.ok(manifest.capabilities.includes('mail.eml.parse'));
assert.ok(manifest.capabilities.includes('mail.attachment.save_to_drive'));

// Verify zero remote URLs or executable strings anywhere in manifest.
const rawManifest = JSON.stringify(manifest);
assert.ok(!FORBIDDEN_URL_RE.test(rawManifest), 'Manifest must not contain URL values');
assert.ok(!/https?:\/\//i.test(rawManifest), 'Manifest must not contain remote URLs');
assert.ok(!/\beval\s*\(|new\s+Function/i.test(rawManifest), 'Manifest must not contain executable strings');

// If sibling ../vaulter/packages/host/src/manifest.ts is present, invoke the live validator directly!
const hostValidatorPath = path.resolve(root, '../vaulter/packages/host/src/manifest.ts');
if (fs.existsSync(hostValidatorPath)) {
  const { validateModuleManifest } = await import(hostValidatorPath);
  const result = validateModuleManifest(manifest);
  assert.equal(
    result.valid,
    true,
    `Sibling @vaulter/host validateModuleManifest failed: ${JSON.stringify(result.errors)}`,
  );
}

// 2. Extended operational capabilities contract.
assert.equal(capabilities.moduleId, 'vaulter/mail');
assert.equal(capabilities.viewerKey, 'vaulter/mail');
assert.deepEqual(capabilities.mimeTypes, ['message/rfc822']);
assert.deepEqual(capabilities.extensions, ['eml']);
assert.equal(capabilities.capabilities.readOnlyByDefault, true);
assert.equal(capabilities.capabilities.remoteImages, false);
assert.equal(capabilities.capabilities.separateMailboxCursor, true);
assert.equal(capabilities.capabilities.opaqueAttachmentHandle, true);
assert.equal(capabilities.capabilities.actorBoundHandles, true);
assert.equal(capabilities.capabilities.explicitDriveSave, true);
assert.equal(capabilities.capabilities.independentSaveReceipt, true);
assert.equal(capabilities.isolation.sandbox, '');
assert.equal(capabilities.isolation.referrerPolicy, 'no-referrer');
assert.equal(capabilities.isolation.blockRemoteImages, true);
assert.equal(capabilities.isolation.allowScripts, false);
assert.equal(capabilities.isolation.allowForms, false);
assert.equal(capabilities.isolation.allowNetwork, false);
assert.equal(capabilities.lifecycle.deleteMessageDeletesDriveCopy, false);
assert.equal(capabilities.lifecycle.disconnectAccountDeletesDriveCopy, false);
assert.equal(capabilities.lifecycle.disconnectAccountDestroysHandles, true);
assert.equal(capabilities.lifecycle.secretRefExposedInApi, false);
assert.ok(Array.isArray(capabilities.localeKeys) && capabilities.localeKeys.length > 0);

// 3. OpenAPI HTTP v1 contract sanity check.
assert.match(openapi, /^openapi:\s*3\.1\.0/m);
for (const expectedPath of [
  '/accounts:',
  '/accounts/{account}:',
  '/accounts/{account}/folders:',
  '/accounts/{account}/threads:',
  '/accounts/{account}/messages:',
  '/accounts/{account}/sync:',
  '/attachments/save-to-drive:',
  '/receipts/{operationId}:',
  '/drafts:',
  '/drafts/{draft}/send:',
]) {
  assert.ok(openapi.includes(expectedPath), `Missing OpenAPI path: ${expectedPath}`);
}

// 4. Package engines & exports point to existing files.
assert.equal(pkg.engines?.node, '>=26.13.1');
assert.ok(pkg.exports && typeof pkg.exports === 'object');
for (const [subpath, target] of Object.entries(pkg.exports)) {
  const fullTarget = path.join(root, String(target));
  assert.ok(fs.existsSync(fullTarget), `Export "${subpath}" target does not exist: ${target}`);
}

// 5. Browser safety check: runtime & vue sources must never import node:* or reference Buffer.
for (const dir of ['packages/runtime/src', 'packages/vue/src']) {
  const fullDir = path.join(root, dir);
  for (const entry of fs.readdirSync(fullDir)) {
    if (!/\.(ts|vue)$/.test(entry)) continue;
    const content = fs.readFileSync(path.join(fullDir, entry), 'utf8');
    assert.ok(!/from\s+['"]node:/.test(content), `Browser-unsafe node:* import in ${dir}/${entry}`);
    assert.ok(!/\bBuffer\./.test(content), `Browser-unsafe Buffer usage in ${dir}/${entry}`);
  }
}

console.log(`host-contract: OK (${manifest.id} v${manifest.version})`);
