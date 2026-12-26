<?php

declare(strict_types=1);

namespace Vaulter\Mail\Integrations;

use Override;
use Packman\Attributes\Api;
use Throwable;
use Vaulter\Drive\Data\UploadOptions;
use Vaulter\Drive\Data\UploadSource;
use Vaulter\Drive\Enums\OnNameConflict;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Vaulter;
use Vaulter\Mail\Contracts\DriveAttachmentSaver;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Data\SavedDriveObject;
use Vaulter\Mail\Exceptions\MailProblemException;

/**
 * Real Vaulter Drive + Vaulter Media integration for saving verified email attachments
 * into a target Drive folder as independent, user-owned files.
 */
#[Api(since: '1.0')]
final readonly class VaulterDriveAttachmentSaver implements DriveAttachmentSaver
{
    public function __construct(private Vaulter $vaulter) {}

    #[Override]
    public function save(
        MailActor $actor,
        string $driveId,
        ?string $targetFolderId,
        string $filename,
        string $verifiedMime,
        string $bytes,
        string $operationId,
    ): SavedDriveObject {
        if ($actor->user === null) {
            throw new MailProblemException('unauthorized', 403, 'An authenticated Drive actor is required to save attachments.');
        }

        $drive = $this->vaulter->findDriveById($driveId);
        if ($drive === null) {
            throw new MailProblemException('destination_not_found', 404, 'Target Drive was not found.');
        }

        $actingDrive = $drive->actingAs($actor->user);
        $parent = $targetFolderId !== null && $targetFolderId !== '' ? $targetFolderId : $actingDrive->root()->id;

        try {
            $node = $actingDrive->files()->upload(
                source: UploadSource::fromString($bytes, $filename),
                options: UploadOptions::make()
                    ->parent($parent)
                    ->name($filename)
                    ->declaredMimeType($verifiedMime)
                    ->onConflict(OnNameConflict::Rename),
            );
        } catch (PermissionDeniedException) {
            throw new MailProblemException('destination_revoked', 403, 'Actor is not authorized to save to the target Drive folder.');
        } catch (NodeNotFoundException) {
            throw new MailProblemException('destination_not_found', 404, 'Target Drive folder was not found.');
        }

        return new SavedDriveObject(
            driveId: $node->driveId,
            targetFolderId: $node->parentId,
            targetNodeId: $node->id,
            filename: $node->name,
            verifiedMime: $verifiedMime,
            sha256: hash('sha256', $bytes),
            sizeBytes: strlen($bytes),
        );
    }

    #[Override]
    public function exists(MailActor $actor, string $driveId, string $nodeId): bool
    {
        if ($actor->user === null) {
            return false;
        }

        $drive = $this->vaulter->findDriveById($driveId);
        if ($drive === null) {
            return false;
        }

        try {
            $node = $drive->actingAs($actor->user)->nodes()->find($nodeId);

            return $node->trashedAt === null;
        } catch (Throwable) {
            return false;
        }
    }
}
