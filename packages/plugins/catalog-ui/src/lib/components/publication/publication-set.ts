import { ID } from '@gauzy/contracts';
import { ICatalogChannel, IChannelPublication, PublicationStatus } from '../../models/catalog.model';

/**
 * The set to write when the channels named are published, or taken off. Every other row goes back as it was, because
 * the API removes what a set leaves out. A row taken off stays, as unpublished, and keeps the day it was published.
 */
export function publicationsAfter(
	rows: readonly IChannelPublication[],
	channelIds: readonly ID[],
	isPublished: boolean
): IChannelPublication[] {
	const status = isPublished ? PublicationStatus.ACTIVE : PublicationStatus.ARCHIVED;
	const kept = rows
		.filter((row) => !channelIds.includes(row.channelId))
		.map((row) => ({ channelId: row.channelId, status: row.status }));
	return [...kept, ...channelIds.map((channelId) => ({ channelId, status }))];
}

/**
 * The first set of a variant that stops following its item: published where the item is, and a row for each channel
 * where it is not. The rows matter, because a variant without any is sold wherever its item is. A channel the item is
 * published on counts also when it was opened after the list of channels was read.
 */
export function ownPublications(
	channels: readonly ICatalogChannel[],
	itemRows: readonly IChannelPublication[]
): IChannelPublication[] {
	const published = new Set(
		itemRows.filter(({ status }) => status === PublicationStatus.ACTIVE).map(({ channelId }) => channelId)
	);
	return [...new Set([...channels.map(({ id }) => id), ...published])].map((channelId) => ({
		channelId,
		status: published.has(channelId) ? PublicationStatus.ACTIVE : PublicationStatus.DRAFT
	}));
}
