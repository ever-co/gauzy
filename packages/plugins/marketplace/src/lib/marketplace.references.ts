import { isUUID } from 'class-validator';
import { ObjectLiteral, Repository } from 'typeorm';
import {
	assertGraphNotForeign,
	assertPlainReferencesNotForeign,
	PlainReferenceColumns,
	RequestContext
} from '@gauzy/core';

/**
 * The ids a seller, an offering or a settlement holds of rows it has no relation to: the account holder a seller is
 * paid through, the price an offering is based on, and the channels and regions stored as JSON lists. A list is held to
 * the table of its single id.
 */
const MARKETPLACE_REFERENCES: PlainReferenceColumns = {
	payoutAccountHolderId: 'payment_account_holder',
	productPriceId: 'product_price',
	channelId: 'channel',
	regionId: 'region'
};

/** The ids of a JSON list. Anything else it carries names no row, so there is nothing to check. */
const idsOf = (list: unknown): string[] => {
	const members: unknown[] = Array.isArray(list) ? list : [list];

	return members.filter((member): member is string => isUUID(member));
};

/** The payload, and one entry per channel and region it lists. */
function plainReferencesOf(payload: object): object[] {
	const { channelIds, regionIds } = payload as { channelIds?: unknown; regionIds?: unknown };
	const channels = idsOf(channelIds).map((channelId) => ({ channelId }));
	const regions = idsOf(regionIds).map((regionId) => ({ regionId }));

	return [payload, ...channels, ...regions];
}

/**
 * Refuses a payload that names a row of another tenant.
 *
 * `create` and `update` of the CRUD base hold the relations of a row to the caller's tenant. The marketplace saves its
 * rows together with their outbox event, past both, so those writes run the check themselves.
 *
 * @param repository The repository of the row that is written.
 * @param payload The row, or the change to one, as the caller stated it.
 * @throws ForbiddenException when an id of it names a row of another tenant.
 */
export async function assertReferencesNotForeign(
	repository: Repository<ObjectLiteral>,
	payload: object
): Promise<void> {
	const { manager, metadata } = repository;
	const tenantId = RequestContext.currentTenantId();

	await assertGraphNotForeign(manager, metadata, [payload], tenantId);
	await assertPlainReferencesNotForeign(manager, plainReferencesOf(payload), MARKETPLACE_REFERENCES, tenantId);
}
