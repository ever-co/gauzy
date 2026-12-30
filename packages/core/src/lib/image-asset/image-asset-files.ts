import { BadRequestException } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { isKeyOfTenant } from '../account-deletion/account-deletion-files';

/** The members of an image asset that name a file, each answered as a link to that file. */
const FILE_MEMBERS = ['url', 'thumb'] as const;

type FileMember = (typeof FILE_MEMBERS)[number];
type ImageAssetFiles = Partial<Record<FileMember, unknown>>;

/** An address the storage providers answer as it is, without signing it. */
const WEB_ADDRESS = /^https?:\/\//;

/**
 * Refuses an image asset that names a stored file outside the tenant's own folders.
 *
 * The storage signs a link to whatever file an image asset names, so a caller who writes the name of someone else's
 * file would be handed that file. A web address is left alone, and so is the name the asset already stores: files
 * uploaded before the folders carried the tenant keep working when their asset is renamed.
 *
 * @param values - What the caller writes.
 * @param tenantId - The tenant of the caller.
 * @param findStored - Reads the asset being changed, only when a name has to be compared with it.
 */
export async function assertFilesOfTenant(
	values: ImageAssetFiles,
	tenantId: ID | null | undefined,
	findStored: () => Promise<ImageAssetFiles | null>
): Promise<void> {
	const foreignMembers = FILE_MEMBERS.filter((member) => !mayBeNamed(values[member], tenantId));
	if (!foreignMembers.length) {
		return;
	}

	const stored = await findStored();
	const isUnchanged = foreignMembers.every((member) => stored?.[member] === values[member]);
	if (!isUnchanged) {
		throw new BadRequestException('The file of an image must be a web address or a file uploaded in this workspace.');
	}
}

function mayBeNamed(value: unknown, tenantId: ID | null | undefined): boolean {
	if (value === undefined || value === null || value === '') {
		return true;
	}
	if (typeof value !== 'string') {
		return false;
	}
	return WEB_ADDRESS.test(value) || isKeyOfTenant(value, tenantId);
}
