import { describe, expect, it } from 'vitest';
import {
  decodeRfc2047Words,
  EmlParseError,
  encodeBase64,
  parseEml,
  utf8Encode,
} from '../packages/runtime/src/index.js';

const PDF_BYTES = utf8Encode('%PDF-1.7\n%%EOF\n');
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

describe('RFC 5322 / MIME .eml parser', () => {
  it('decodes RFC 2047 encoded words (Base64 & Q-encoding) and unfolds headers', () => {
    const encodedSubject = `=?UTF-8?B?${encodeBase64(utf8Encode('Счёт №42'))}?= =?UTF-8?Q?_=E2=80=94_Q4?=`;
    expect(decodeRfc2047Words(encodedSubject)).toBe('Счёт №42 — Q4');
  });

  it('parses multipart/mixed + multipart/alternative + multipart/related with cid inline images, attachments, and thread keys', () => {
    const rawEml = [
      'From: =?UTF-8?B?0JDQu9C40YHQsA==?= <alice@example.test>',
      'To: Bob <bob@example.test>, Carol <carol@example.test>',
      'Cc: audit@example.test',
      'Subject: =?UTF-8?Q?Re:_Contract_=2310?=',
      'Date: Tue, 23 Dec 2026 10:00:00 +0000',
      'Message-ID: <msg-3@example.test>',
      'In-Reply-To: <msg-2@example.test>',
      'References: <msg-1@example.test> <msg-2@example.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="outer-b"',
      '',
      '--outer-b',
      'Content-Type: multipart/related; boundary="rel-b"',
      '',
      '--rel-b',
      'Content-Type: multipart/alternative; boundary="alt-b"',
      '',
      '--alt-b',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Hello =3D world!',
      '--alt-b',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 7bit',
      '',
      '<p>Hello <strong>HTML</strong></p><img src="cid:logo-1"><img src="https://tracker.test/px.gif"><script>alert(1)</script>',
      '--alt-b--',
      '--rel-b',
      'Content-Type: image/png; name="logo.png"',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-ID: <logo-1>',
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64(PNG_BYTES),
      '--rel-b--',
      '--outer-b',
      'Content-Type: application/pdf; name="contract.pdf"',
      'Content-Disposition: attachment; filename*=UTF-8\'\'contract%20final.pdf',
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64(PDF_BYTES),
      '--outer-b--',
      '',
    ].join('\r\n');

    const parsed = parseEml(rawEml);

    expect(parsed.subject).toBe('Re: Contract #10');
    expect(parsed.from).toBe('Алиса <alice@example.test>');
    expect(parsed.to).toEqual(['Bob <bob@example.test>', 'Carol <carol@example.test>']);
    expect(parsed.cc).toEqual(['audit@example.test']);
    expect(parsed.messageId).toBe('msg-3@example.test');
    expect(parsed.inReplyTo).toBe('msg-2@example.test');
    expect(parsed.references).toEqual(['msg-1@example.test', 'msg-2@example.test']);
    expect(parsed.threadKey).toBe('msg-1@example.test');
    expect(parsed.textBody.trim()).toBe('Hello = world!');

    // HTML body is automatically sanitized in restricted HT01 mode.
    expect(parsed.htmlPreview.html).toContain('<strong>HTML</strong>');
    expect(parsed.htmlPreview.html).not.toContain('<script');
    expect(parsed.htmlPreview.html).not.toContain('tracker.test');
    expect(parsed.htmlPreview.blockedRemoteImages.length).toBeGreaterThanOrEqual(2);

    // Both inline cid attachment and regular attachment extracted with SHA-256.
    expect(parsed.attachments).toHaveLength(2);
    const inline = parsed.inlineByCid.get('logo-1');
    expect(inline?.filename).toBe('logo.png');
    expect(inline?.isInline).toBe(true);
    expect(inline?.sizeBytes).toBe(PNG_BYTES.byteLength);

    const pdf = parsed.attachments.find((a) => a.declaredMimeType === 'application/pdf');
    expect(pdf?.filename).toBe('contract final.pdf');
    expect(pdf?.sizeBytes).toBe(PDF_BYTES.byteLength);
  });

  it('enforces byte and part budgets safely', () => {
    expect(() => parseEml('Subject: Big\r\n\r\n' + 'x'.repeat(200), { maxBytes: 100 })).toThrowError(
      EmlParseError,
    );
  });
});
