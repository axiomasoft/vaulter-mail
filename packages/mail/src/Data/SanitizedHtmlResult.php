<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class SanitizedHtmlResult
{
    /**
     * @param list<array{url: string, attr: string, path: string, reason: string}> $blockedRemoteImages
     * @param list<array{kind: string, reason: string, path: string}>              $excluded
     */
    public function __construct(
        public string $html,
        public string $plainText,
        public array $blockedRemoteImages,
        public array $excluded,
        public bool $exceededBudget,
        public string $csp,
        public string $srcDoc,
    ) {}

    /** @return array<string, mixed> */
    public function toArray(): array
    {
        return [
            'html' => $this->html,
            'plainText' => $this->plainText,
            'blockedRemoteImages' => $this->blockedRemoteImages,
            'excluded' => $this->excluded,
            'exceededBudget' => $this->exceededBudget,
            'viewerHandoff' => [
                'viewerKey' => 'vaulter/html-source',
                'mode' => 'restricted-static',
                'sandbox' => '',
                'referrerPolicy' => 'no-referrer',
                'blockRemoteImages' => true,
                'allowScripts' => false,
                'allowForms' => false,
                'allowNetwork' => false,
                'csp' => $this->csp,
                'srcDoc' => $this->srcDoc,
                'exceededBudget' => $this->exceededBudget,
            ],
        ];
    }
}
