<?php

declare(strict_types=1);

namespace Vaulter\Mail\Sanitization;

use DOMDocument;
use DOMElement;
use DOMNode;
use DOMText;
use Packman\Attributes\Api;
use Vaulter\Mail\Configuration\MailOptions;
use Vaulter\Mail\Data\SanitizedHtmlResult;

#[Api(since: '1.0')]
final readonly class MailHtmlSanitizer
{
    /** @var array<string, true> */
    private const array ALLOWED_TAGS = [
        'p' => true, 'div' => true, 'span' => true,
        'h1' => true, 'h2' => true, 'h3' => true, 'h4' => true, 'h5' => true, 'h6' => true,
        'strong' => true, 'b' => true, 'em' => true, 'i' => true, 'u' => true, 's' => true,
        'small' => true, 'mark' => true, 'ul' => true, 'ol' => true, 'li' => true,
        'table' => true, 'thead' => true, 'tbody' => true, 'tfoot' => true,
        'tr' => true, 'th' => true, 'td' => true, 'caption' => true,
        'pre' => true, 'code' => true, 'blockquote' => true,
        'br' => true, 'hr' => true, 'img' => true,
    ];

    /** @var array<string, true> */
    private const array SKIP_CONTENT_TAGS = [
        'script' => true, 'style' => true, 'iframe' => true, 'frame' => true, 'frameset' => true,
        'object' => true, 'embed' => true, 'applet' => true, 'svg' => true, 'math' => true,
        'meta' => true, 'base' => true, 'link' => true, 'input' => true, 'button' => true,
        'select' => true, 'textarea' => true, 'head' => true, 'title' => true,
        'noscript' => true, 'template' => true, 'xmp' => true, 'noembed' => true,
        'noframes' => true, 'video' => true, 'audio' => true, 'picture' => true,
        'source' => true, 'track' => true, 'canvas' => true, 'portal' => true, 'dialog' => true,
    ];

    /** @var array<string, true> */
    private const array VOID_TAGS = [
        'br' => true, 'hr' => true, 'img' => true,
    ];

    /** @var array<string, array<string, true>> */
    private const array ALLOWED_ATTRS = [
        'img' => ['alt' => true, 'src' => true, 'width' => true, 'height' => true],
        'th' => ['colspan' => true, 'rowspan' => true, 'scope' => true],
        'td' => ['colspan' => true, 'rowspan' => true],
    ];

    /** @var array<string, string> */
    private const array FORBIDDEN_REASONS = [
        'script' => 'Active scripts are excluded from restricted mail preview',
        'style' => 'Custom stylesheets are excluded from restricted mail preview',
        'form' => 'Interactive forms are excluded from restricted mail preview',
        'input' => 'Form controls are excluded from restricted mail preview',
        'button' => 'Interactive controls are excluded from restricted mail preview',
        'select' => 'Form controls are excluded from restricted mail preview',
        'textarea' => 'Form controls are excluded from restricted mail preview',
        'iframe' => 'Nested frames are excluded from restricted mail preview',
        'frame' => 'Nested frames are excluded from restricted mail preview',
        'object' => 'Plugins are excluded from restricted mail preview',
        'embed' => 'Plugins are excluded from restricted mail preview',
        'applet' => 'Plugins are excluded from restricted mail preview',
        'svg' => 'Inline SVG is excluded from restricted mail preview',
        'math' => 'MathML is excluded from restricted mail preview',
        'base' => 'Base URL overrides are excluded from restricted mail preview',
        'meta' => 'Meta/refresh directives are excluded from restricted mail preview',
        'link' => 'External stylesheet and resource links are excluded from restricted mail preview',
        'a' => 'Navigation links are stripped in restricted mail preview',
    ];

    public function __construct(private MailOptions $options = new MailOptions) {}

    public function sanitize(string $rawHtml, ?bool $allowSafeInlineDataImages = null): SanitizedHtmlResult
    {
        $allowInline = $allowSafeInlineDataImages ?? $this->options->allowSafeInlineDataImages;
        $byteLength = strlen($rawHtml);

        if ($byteLength > $this->options->maxHtmlBytes) {
            $csp = self::buildCsp(false);

            return new SanitizedHtmlResult(
                html: '',
                plainText: '',
                blockedRemoteImages: [],
                excluded: [[
                    'kind' => 'budget:bytes',
                    'reason' => sprintf('HTML body (%d bytes) exceeds limit (%d bytes)', $byteLength, $this->options->maxHtmlBytes),
                    'path' => '/',
                ]],
                exceededBudget: true,
                csp: $csp,
                srcDoc: self::wrapSrcDoc('', $csp),
            );
        }

        if (trim($rawHtml) === '') {
            $csp = self::buildCsp(false);

            return new SanitizedHtmlResult(
                html: '',
                plainText: '',
                blockedRemoteImages: [],
                excluded: [],
                exceededBudget: false,
                csp: $csp,
                srcDoc: self::wrapSrcDoc('', $csp),
            );
        }

        $previousInternal = libxml_use_internal_errors(true);
        $dom = new DOMDocument('1.0', 'UTF-8');
        $wrapped = '<?xml encoding="UTF-8"?>'.$rawHtml;
        $dom->loadHTML($wrapped, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
        libxml_clear_errors();
        libxml_use_internal_errors($previousInternal);

        /** @var list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages */
        $blockedRemoteImages = [];
        /** @var list<array{kind: string, reason: string, path: string}> $excluded */
        $excluded = [];
        $nodeCount = 0;
        $exceededBudget = false;
        $emittedInlineImage = false;
        $htmlParts = [];
        $textParts = [];

        foreach ($dom->childNodes as $child) {
            $this->walkNode(
                node: $child,
                path: '/',
                depth: 1,
                inHead: false,
                allowInline: $allowInline,
                nodeCount: $nodeCount,
                exceededBudget: $exceededBudget,
                emittedInlineImage: $emittedInlineImage,
                blockedRemoteImages: $blockedRemoteImages,
                excluded: $excluded,
                htmlParts: $htmlParts,
                textParts: $textParts,
            );
        }

        $html = implode('', $htmlParts);
        $plainText = trim((string) preg_replace("/\n{3,}/", "\n\n", implode('', $textParts)));
        $csp = self::buildCsp($emittedInlineImage);

        return new SanitizedHtmlResult(
            html: $html,
            plainText: $plainText,
            blockedRemoteImages: $blockedRemoteImages,
            excluded: $excluded,
            exceededBudget: $exceededBudget,
            csp: $csp,
            srcDoc: self::wrapSrcDoc($html, $csp),
        );
    }

    /**
     * @param list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     * @param list<array{kind: string, reason: string, path: string}>              $excluded
     * @param list<string>                                                         $htmlParts
     * @param list<string>                                                         $textParts
     */
    private function walkNode(
        DOMNode $node,
        string $path,
        int $depth,
        bool $inHead,
        bool $allowInline,
        int &$nodeCount,
        bool &$exceededBudget,
        bool &$emittedInlineImage,
        array &$blockedRemoteImages,
        array &$excluded,
        array &$htmlParts,
        array &$textParts,
    ): void {
        if ($exceededBudget) {
            return;
        }
        if ($depth > $this->options->maxHtmlDepth || $nodeCount >= $this->options->maxHtmlNodes) {
            $exceededBudget = true;

            return;
        }

        if ($node instanceof DOMText) {
            if (!$inHead && $node->wholeText !== '') {
                $htmlParts[] = self::escapeHtml($node->wholeText);
                $textParts[] = $node->wholeText;
                $nodeCount++;
            }

            return;
        }

        if (!$node instanceof DOMElement) {
            return;
        }

        $tag = strtolower($node->tagName);

        if ($tag === 'html' || $tag === 'body') {
            $this->inspectTrackers($node, '/'.$tag, $blockedRemoteImages, $excluded, true);
            foreach ($node->childNodes as $child) {
                $this->walkNode($child, '/', $depth, false, $allowInline, $nodeCount, $exceededBudget, $emittedInlineImage, $blockedRemoteImages, $excluded, $htmlParts, $textParts);
            }

            return;
        }

        if ($tag === 'head') {
            $this->inspectTrackers($node, '/head', $blockedRemoteImages, $excluded, true);
            $idx = 0;
            foreach ($node->childNodes as $child) {
                if ($child instanceof DOMElement) {
                    $childTag = strtolower($child->tagName);
                    $childPath = '/head/'.$childTag.'['.$idx.']';
                    $excluded[] = [
                        'kind' => 'tag:'.$childTag,
                        'reason' => self::FORBIDDEN_REASONS[$childTag] ?? sprintf('Head element <%s> excluded from restricted mail preview', $childTag),
                        'path' => $childPath,
                    ];
                    $this->scanSkippedSubtree($child, $childPath, $depth + 1, $nodeCount, $exceededBudget, $blockedRemoteImages, $excluded);
                }
                $idx++;
            }

            return;
        }

        $currentPath = $path.$tag.'['.$nodeCount.']';

        if (!isset(self::ALLOWED_TAGS[$tag])) {
            $excluded[] = [
                'kind' => 'tag:'.$tag,
                'reason' => self::FORBIDDEN_REASONS[$tag] ?? sprintf('Unsupported element <%s> excluded from restricted mail preview', $tag),
                'path' => $currentPath,
            ];
            $this->inspectTrackers($node, $currentPath, $blockedRemoteImages, $excluded, true);

            if (isset(self::SKIP_CONTENT_TAGS[$tag])) {
                foreach ($node->childNodes as $child) {
                    if ($child instanceof DOMElement) {
                        $this->scanSkippedSubtree($child, $currentPath.'/'.strtolower($child->tagName), $depth + 1, $nodeCount, $exceededBudget, $blockedRemoteImages, $excluded);
                    }
                }

                return;
            }

            foreach ($node->childNodes as $child) {
                $this->walkNode($child, $currentPath.'/', $depth + 1, $inHead, $allowInline, $nodeCount, $exceededBudget, $emittedInlineImage, $blockedRemoteImages, $excluded, $htmlParts, $textParts);
            }

            return;
        }

        $safeAttrs = $this->sanitizeAttributes(
            node: $node,
            tag: $tag,
            path: $currentPath,
            allowInline: $allowInline,
            emittedInlineImage: $emittedInlineImage,
            blockedRemoteImages: $blockedRemoteImages,
            excluded: $excluded,
        );

        $attrStr = '';
        foreach ($safeAttrs as $attrName => $attrValue) {
            $attrStr .= ' '.$attrName.'="'.self::escapeHtml($attrValue).'"';
        }

        $nodeCount++;

        if (isset(self::VOID_TAGS[$tag])) {
            $htmlParts[] = '<'.$tag.$attrStr.'>';
            if ($tag === 'br' || $tag === 'hr') {
                $textParts[] = "\n";
            }

            return;
        }

        $htmlParts[] = '<'.$tag.$attrStr.'>';
        foreach ($node->childNodes as $child) {
            $this->walkNode($child, $currentPath.'/', $depth + 1, $inHead, $allowInline, $nodeCount, $exceededBudget, $emittedInlineImage, $blockedRemoteImages, $excluded, $htmlParts, $textParts);
        }
        $htmlParts[] = '</'.$tag.'>';

        if (in_array($tag, ['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'], true)) {
            $textParts[] = "\n";
        }
    }

    /**
     * @param list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     * @param list<array{kind: string, reason: string, path: string}>              $excluded
     */
    private function scanSkippedSubtree(
        DOMElement $node,
        string $path,
        int $depth,
        int &$nodeCount,
        bool &$exceededBudget,
        array &$blockedRemoteImages,
        array &$excluded,
    ): void {
        if ($exceededBudget || $depth > $this->options->maxHtmlDepth || $nodeCount >= $this->options->maxHtmlNodes) {
            $exceededBudget = true;

            return;
        }
        $nodeCount++;
        $this->inspectTrackers($node, $path, $blockedRemoteImages, $excluded, false);
        foreach ($node->childNodes as $child) {
            if ($child instanceof DOMElement) {
                $this->scanSkippedSubtree($child, $path.'/'.strtolower($child->tagName), $depth + 1, $nodeCount, $exceededBudget, $blockedRemoteImages, $excluded);
            }
        }
    }

    /**
     * @param list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     * @param list<array{kind: string, reason: string, path: string}>              $excluded
     */
    private function inspectTrackers(
        DOMElement $node,
        string $path,
        array &$blockedRemoteImages,
        array &$excluded,
        bool $recordExclusions,
    ): void {
        $tag = strtolower($node->tagName);
        foreach ($node->attributes as $attr) {
            $name = strtolower($attr->name);
            $value = $attr->value;

            if (str_starts_with($name, 'on')) {
                if ($recordExclusions) {
                    $excluded[] = [
                        'kind' => 'attr:'.$name,
                        'reason' => 'Event handler attributes are excluded from restricted mail preview',
                        'path' => $path.'@'.$name,
                    ];
                }

                continue;
            }

            if ($name === 'style') {
                $this->extractCssUrls($value, 'style', $path.'@style', $blockedRemoteImages);
                if ($recordExclusions) {
                    $excluded[] = [
                        'kind' => 'attr:style',
                        'reason' => 'Inline styles are excluded from restricted mail preview',
                        'path' => $path.'@style',
                    ];
                }

                continue;
            }

            if (in_array($name, ['srcset', 'background', 'poster'], true)) {
                if (trim($value) !== '') {
                    $blockedRemoteImages[] = [
                        'url' => $value,
                        'attr' => $name,
                        'path' => $path.'@'.$name,
                        'reason' => sprintf('External resource attribute "%s" is blocked in mail preview', $name),
                    ];
                }

                continue;
            }

            if ($tag !== 'img' && in_array($name, ['src', 'href', 'xlink:href', 'data', 'ping'], true) && self::isExternalUrl($value)) {
                if (in_array($tag, ['link', 'source', 'video', 'audio', 'iframe', 'frame', 'embed', 'object', 'input', 'image', 'feimage'], true)) {
                    $blockedRemoteImages[] = [
                        'url' => trim($value),
                        'attr' => $name,
                        'path' => $path.'@'.$name,
                        'reason' => sprintf('External resource reference on <%s> is blocked in mail preview', $tag),
                    ];
                }
            }
        }

        if ($tag === 'style' && $node->textContent !== '') {
            $this->extractCssUrls($node->textContent, 'style-body', $path.'#text', $blockedRemoteImages);
        }
    }

    /**
     * @param  list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     * @param  list<array{kind: string, reason: string, path: string}>              $excluded
     * @return array<string, string>
     */
    private function sanitizeAttributes(
        DOMElement $node,
        string $tag,
        string $path,
        bool $allowInline,
        bool &$emittedInlineImage,
        array &$blockedRemoteImages,
        array &$excluded,
    ): array {
        $safe = [];
        $allowedForTag = self::ALLOWED_ATTRS[$tag] ?? [];

        foreach ($node->attributes as $attr) {
            $name = strtolower($attr->name);
            $value = $attr->value;

            if (str_starts_with($name, 'on')) {
                $excluded[] = [
                    'kind' => 'attr:'.$name,
                    'reason' => 'Event handler attributes are excluded from restricted mail preview',
                    'path' => $path.'@'.$name,
                ];

                continue;
            }

            if ($name === 'style') {
                $this->extractCssUrls($value, 'style', $path.'@style', $blockedRemoteImages);
                $excluded[] = [
                    'kind' => 'attr:style',
                    'reason' => 'Inline styles are excluded from restricted mail preview',
                    'path' => $path.'@style',
                ];

                continue;
            }

            if (in_array($name, ['srcset', 'background', 'poster'], true)) {
                if (trim($value) !== '') {
                    $blockedRemoteImages[] = [
                        'url' => $value,
                        'attr' => $name,
                        'path' => $path.'@'.$name,
                        'reason' => sprintf('External resource attribute "%s" is blocked in mail preview', $name),
                    ];
                }
                $excluded[] = [
                    'kind' => 'attr:'.$name,
                    'reason' => 'External media attributes are excluded from restricted mail preview',
                    'path' => $path.'@'.$name,
                ];

                continue;
            }

            if (in_array($name, ['href', 'action', 'formaction'], true)) {
                $excluded[] = [
                    'kind' => 'attr:'.$name,
                    'reason' => 'Navigation and submission attributes are excluded from restricted mail preview',
                    'path' => $path.'@'.$name,
                ];

                continue;
            }

            if ($tag === 'img' && $name === 'src') {
                if ($allowInline) {
                    $canonical = $this->validateSafeInlineDataImage($value);
                    if ($canonical !== null) {
                        $safe['src'] = $canonical;
                        $emittedInlineImage = true;

                        continue;
                    }
                }
                $blockedRemoteImages[] = [
                    'url' => $value,
                    'attr' => 'src',
                    'path' => $path.'@src',
                    'reason' => self::isExternalUrl($value)
                        ? 'Remote image loading is blocked by mail privacy policy'
                        : 'Non-allowlisted image source is blocked by mail preview policy',
                ];
                $excluded[] = [
                    'kind' => 'attr:src',
                    'reason' => 'Image source excluded from restricted mail preview',
                    'path' => $path.'@src',
                ];

                continue;
            }

            if (isset($allowedForTag[$name])) {
                if (in_array($name, ['width', 'height', 'colspan', 'rowspan'], true) && preg_match('/^\d{1,5}$/', trim($value)) !== 1) {
                    continue;
                }
                if ($name === 'scope' && preg_match('/^(row|col|rowgroup|colgroup)$/i', trim($value)) !== 1) {
                    continue;
                }
                $safe[$name] = $value;
            }
        }

        return $safe;
    }

    /**
     * @param list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     */
    private function extractCssUrls(string $css, string $attr, string $path, array &$blockedRemoteImages): void
    {
        if (preg_match_all('/url\s*\(\s*([\'"]?)([^\)\'"]+)\1\s*\)/i', $css, $matches) > 0) {
            foreach ($matches[2] as $url) {
                $trimmed = trim($url);
                if ($trimmed !== '') {
                    $blockedRemoteImages[] = [
                        'url' => $trimmed,
                        'attr' => $attr,
                        'path' => $path,
                        'reason' => 'CSS url() resource loading is blocked in mail preview',
                    ];
                }
            }
        }
        if (preg_match_all('/@import\s+(?:url\s*\(\s*)?([\'"]?)([^\)\'";\s]+)\1/i', $css, $imports) > 0) {
            foreach ($imports[2] as $url) {
                $trimmed = trim($url);
                if ($trimmed !== '') {
                    $blockedRemoteImages[] = [
                        'url' => $trimmed,
                        'attr' => $attr,
                        'path' => $path,
                        'reason' => 'CSS @import resource loading is blocked in mail preview',
                    ];
                }
            }
        }
    }

    private function validateSafeInlineDataImage(string $rawUrl): ?string
    {
        if (preg_match('/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+\/=\s]+)$/i', trim($rawUrl), $matches) !== 1) {
            return null;
        }
        $declared = strtolower($matches[1]);
        $cleaned = preg_replace('/\s+/', '', $matches[2]);
        if (!is_string($cleaned) || $cleaned === '') {
            return null;
        }
        $decoded = base64_decode($cleaned, true);
        if (!is_string($decoded) || $decoded === '' || strlen($decoded) > $this->options->maxInlineImageBytes) {
            return null;
        }

        $verified = match (true) {
            str_starts_with($decoded, "\x89PNG\r\n\x1a\n") => 'png',
            str_starts_with($decoded, "\xff\xd8\xff") => 'jpeg',
            strlen($decoded) >= 12 && str_starts_with($decoded, 'RIFF') && substr($decoded, 8, 4) === 'WEBP' => 'webp',
            default => null,
        };

        if ($verified === null || $verified !== $declared) {
            return null;
        }

        return 'data:image/'.$verified.';base64,'.base64_encode($decoded);
    }

    private static function isExternalUrl(string $raw): bool
    {
        $trimmed = trim($raw);

        return $trimmed !== '' && preg_match('/^(https?:|ftp:|cid:|\/\/)/i', $trimmed) === 1;
    }

    private static function escapeHtml(string $value): string
    {
        return htmlspecialchars($value, ENT_QUOTES | ENT_HTML5 | ENT_SUBSTITUTE, 'UTF-8');
    }

    private static function buildCsp(bool $emittedInlineImage): string
    {
        $imgSrc = $emittedInlineImage ? 'data:' : "'none'";

        return "default-src 'none'; script-src 'none'; style-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; img-src ".$imgSrc.';';
    }

    private static function wrapSrcDoc(string $html, string $csp): string
    {
        return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'.self::escapeHtml($csp).'"></head><body>'.$html.'</body></html>';
    }
}
