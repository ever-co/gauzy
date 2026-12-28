import { PublicationStatus } from '../../models/catalog.model';
import { CHANNELS } from '../../testing/catalog-fixtures';
import { ownPublications, publicationsAfter } from './publication-set';

jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());

const { ACTIVE, ARCHIVED, DRAFT } = PublicationStatus;

describe('publicationsAfter', () => {
	const rows = [
		{ channelId: 'web', status: ACTIVE, publishedAt: '2026-05-01T00:00:00Z' },
		{ channelId: 'pos', status: DRAFT }
	];

	it('takes a channel off and sends every other row back as it was', () => {
		expect(publicationsAfter(rows, ['web'], false)).toEqual([
			{ channelId: 'pos', status: DRAFT },
			{ channelId: 'web', status: ARCHIVED }
		]);
	});

	it('publishes several channels at once, with or without a row', () => {
		expect(publicationsAfter(rows, ['pos', 'b2b'], true)).toEqual([
			{ channelId: 'web', status: ACTIVE },
			{ channelId: 'pos', status: ACTIVE },
			{ channelId: 'b2b', status: ACTIVE }
		]);
	});
});

describe('ownPublications', () => {
	it('starts where the item is sold, with a row for every channel, so the variant no longer follows the item', () => {
		const itemRows = [
			{ channelId: 'web', status: ACTIVE },
			{ channelId: 'pos', status: ARCHIVED }
		];
		expect(ownPublications(CHANNELS, itemRows)).toEqual([
			{ channelId: 'web', status: ACTIVE },
			{ channelId: 'pos', status: DRAFT },
			{ channelId: 'b2b', status: DRAFT }
		]);
	});

	it('keeps a channel the item is published on that was opened after the list was read', () => {
		const itemRows = [
			{ channelId: 'new', status: ACTIVE },
			{ channelId: 'old', status: ARCHIVED }
		];
		expect(ownPublications([CHANNELS[0]], itemRows)).toEqual([
			{ channelId: 'web', status: DRAFT },
			{ channelId: 'new', status: ACTIVE }
		]);
	});
});
