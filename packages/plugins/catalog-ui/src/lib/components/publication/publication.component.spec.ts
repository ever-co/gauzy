jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());

import { Observable, of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { ICatalogChannel, IChannelPublication, PublicationStatus } from '../../models/catalog.model';
import { ALL_PERMISSIONS, answering, apiError, CHANNELS, render, textOf } from '../../testing/catalog-fixtures';
import { ProductPublicationComponent } from './product-publication.component';
import { VariantPublicationComponent } from './variant-publication.component';

const { ACTIVE, ARCHIVED, DRAFT } = PublicationStatus;

const ON_WEB: IChannelPublication[] = [{ channelId: 'web', status: ACTIVE, publishedAt: '2026-05-04T10:00:00Z' }];

describe('The channels of an item', () => {
	function open(rows: IChannelPublication[] = ON_WEB, permissions = ALL_PERMISSIONS) {
		const api = {
			channels: jest.fn(() => of(CHANNELS)),
			productChannels: jest.fn(() => of(rows)),
			publishProduct: answering(rows),
			unpublishProduct: answering(rows)
		};
		const page = render(ProductPublicationComponent, { api, permissions, inputs: { productId: 'mug' } });
		return { api, page };
	}

	it('shows every channel with its state and since when', () => {
		const { page } = open([
			...ON_WEB,
			{ channelId: 'pos', status: ARCHIVED, unpublishedAt: '2026-06-02T10:00:00Z' }
		]);
		expect(page.text('channel-web')).toContain('Published May 4, 2026');
		expect(page.text('channel-pos')).toContain('Unpublished Jun 2, 2026');
		expect(page.text('channel-b2b')).toContain('This channel is not active Never published');
	});

	it('publishes on a channel and shows what the API holds after it', () => {
		const { api, page } = open();
		api.publishProduct.mockReturnValue(of([...ON_WEB, { channelId: 'pos', status: ACTIVE }]));
		page.click('toggle', page.find('channel-pos'));
		expect(api.publishProduct).toHaveBeenCalledWith('mug', ['pos']);
		expect(textOf(page.find('channel-pos'))).toContain('Published');
		expect(textOf(page.find('channel-pos'))).toContain('Unpublish');
	});

	it('takes the item off a channel', () => {
		const { api, page } = open();
		api.unpublishProduct.mockReturnValue(of([{ channelId: 'web', status: ARCHIVED }]));
		page.click('toggle', page.find('channel-web'));
		expect(api.unpublishProduct).toHaveBeenCalledWith('mug', ['web']);
		expect(api.publishProduct).not.toHaveBeenCalled();
		expect(textOf(page.find('channel-web'))).toContain('Unpublished');
	});

	it('publishes on every channel where it is not yet, in one request', () => {
		const { api, page } = open();
		page.click('publish-all');
		expect(api.publishProduct.mock.calls).toEqual([['mug', ['pos', 'b2b']]]);
	});

	it('makes one change at a time', () => {
		const { api, page } = open();
		api.publishProduct.mockReturnValue(new Subject());
		page.click('toggle', page.find('channel-pos'));
		page.click('toggle', page.find('channel-b2b'));
		expect(api.publishProduct).toHaveBeenCalledTimes(1);
	});

	it('keeps showing a change over an answer that was on its way before it', () => {
		const channels = jest.fn<Observable<ICatalogChannel[]>, []>(() => throwError(() => apiError(500)));
		const productChannels = jest.fn<Observable<IChannelPublication[]>, []>(() => of(ON_WEB));
		const unpublishProduct = answering([{ channelId: 'web', status: ARCHIVED }]);
		const page = render(ProductPublicationComponent, {
			api: { channels, productChannels, unpublishProduct },
			inputs: { productId: 'mug' }
		});
		const late = new Subject<IChannelPublication[]>();
		channels.mockReturnValue(of(CHANNELS));
		productChannels.mockReturnValue(late);
		page.click('retry');
		page.click('toggle', page.find('channel-web'));
		late.next(ON_WEB);
		page.settle();
		expect(textOf(page.find('channel-web'))).toContain('Unpublished');
	});

	it('keeps the state on screen and says why when the API refuses', () => {
		const { api, page } = open();
		api.unpublishProduct.mockReturnValue(throwError(() => apiError(400, 'The channel is closed.')));
		page.click('toggle', page.find('channel-web'));
		expect(textOf(page.el)).toContain('The change was not saved. The channel is closed.');
		expect(textOf(page.find('channel-web'))).toContain('Published');
	});

	it('is only shown to a person who may not edit products', () => {
		const { page } = open(ON_WEB, [PermissionsEnum.PRODUCTS_VIEW, PermissionsEnum.CHANNELS_VIEW]);
		expect(page.text('channel-web')).toContain('Published');
		expect(page.find('toggle')).toBeNull();
		expect(page.find('publish-all')).toBeNull();
	});

	it('names the permission that is missing when the channels are refused', () => {
		const page = render(ProductPublicationComponent, {
			api: { channels: () => throwError(() => apiError(403)), productChannels: () => of(ON_WEB) },
			inputs: { productId: 'mug' }
		});
		expect(textOf(page.el)).toContain('You need the permission to view channels');
		expect(page.find('channels')).toBeNull();
	});
});

describe('The channels of a variant', () => {
	function open(rows: IChannelPublication[]) {
		const api = {
			channels: jest.fn(() => of(CHANNELS)),
			productChannels: answering(ON_WEB),
			variantChannels: jest.fn(() => of(rows)),
			replaceVariantChannels: jest.fn((_id: string, items: IChannelPublication[]) => of(items))
		};
		const page = render(VariantPublicationComponent, {
			api,
			inputs: { variantId: 'mug-red', productId: 'mug' }
		});
		return { api, page };
	}

	it('follows its item while it has no channels of its own', () => {
		const { page } = open([]);
		expect(page.text('variant-mode')).toBe('Sold wherever the item is published');
		expect(page.find('channels')).toBeNull();
	});

	it('starts with the channels of its item when it gets its own', () => {
		const { api, page } = open([]);
		page.click('variant-mode-change');
		expect(api.replaceVariantChannels).toHaveBeenCalledWith('mug-red', [
			{ channelId: 'web', status: ACTIVE },
			{ channelId: 'pos', status: DRAFT },
			{ channelId: 'b2b', status: DRAFT }
		]);
		expect(page.text('variant-mode')).toBe('Sold only where both the item and this variant are published');
		expect(page.text('channel-web')).toContain('Published');
	});

	it('starts with the channels its item has at that moment', () => {
		const { api, page } = open([]);
		api.productChannels.mockReturnValue(of([{ channelId: 'pos', status: ACTIVE }]));
		page.click('variant-mode-change');
		expect(api.productChannels).toHaveBeenCalledWith('mug');
		expect(api.replaceVariantChannels).toHaveBeenCalledWith('mug-red', [
			{ channelId: 'web', status: DRAFT },
			{ channelId: 'pos', status: ACTIVE },
			{ channelId: 'b2b', status: DRAFT }
		]);
	});

	it('goes on following its item while the channels of the item cannot be read', () => {
		const { api, page } = open([]);
		api.productChannels.mockReturnValue(throwError(() => apiError(500, 'Not now.')));
		page.click('variant-mode-change');
		expect(api.replaceVariantChannels).not.toHaveBeenCalled();
		expect(textOf(page.el)).toContain('The change was not saved. Not now.');
		expect(page.text('variant-mode')).toBe('Sold wherever the item is published');
	});

	it('keeps the channels somebody else gave it meanwhile', () => {
		const { api, page } = open([]);
		api.variantChannels.mockReturnValue(of([{ channelId: 'b2b', status: ACTIVE }]));
		page.click('variant-mode-change');
		expect(api.replaceVariantChannels).not.toHaveBeenCalled();
		expect(page.text('variant-mode')).toBe('Sold only where both the item and this variant are published');
		expect(textOf(page.find('channel-b2b'))).toContain('Published');
	});

	it('is taken off one channel without losing a change made meanwhile by somebody else', () => {
		const { api, page } = open([{ channelId: 'web', status: ACTIVE }]);
		api.variantChannels.mockReturnValue(
			of([
				{ channelId: 'web', status: ACTIVE },
				{ channelId: 'pos', status: ACTIVE }
			])
		);
		page.click('toggle', page.find('channel-web'));
		expect(api.replaceVariantChannels).toHaveBeenCalledWith('mug-red', [
			{ channelId: 'pos', status: ACTIVE },
			{ channelId: 'web', status: ARCHIVED }
		]);
	});

	it('goes on following its item when somebody else made it do so meanwhile', () => {
		const { api, page } = open([
			{ channelId: 'web', status: ACTIVE },
			{ channelId: 'pos', status: ACTIVE }
		]);
		api.variantChannels.mockReturnValue(of([]));
		page.click('toggle', page.find('channel-web'));
		expect(api.replaceVariantChannels).not.toHaveBeenCalled();
		expect(page.text('variant-mode')).toBe('Sold wherever the item is published');
	});

	it('follows its item again once its own channels are gone', () => {
		const { api, page } = open([{ channelId: 'web', status: ACTIVE }]);
		page.click('variant-mode-change');
		expect(api.replaceVariantChannels).toHaveBeenCalledWith('mug-red', []);
		expect(page.text('variant-mode')).toBe('Sold wherever the item is published');
	});
});
