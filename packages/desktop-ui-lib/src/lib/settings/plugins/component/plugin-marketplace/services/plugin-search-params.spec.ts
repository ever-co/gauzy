import { PluginStatus, PluginType } from '@gauzy/contracts';
import { toPluginSearchParams } from './plugin-search-params';

describe('toPluginSearchParams', () => {
	it('names the filters as the API does', () => {
		expect(
			toPluginSearchParams({
				search: 'time',
				categories: ['c1', 'c2'],
				status: [PluginStatus.ACTIVE],
				types: [PluginType.DESKTOP],
				license: ['MIT'],
				priceRange: { min: 0, max: 0 },
				minDownloads: 5,
				featured: true,
				verified: true,
				sortBy: 'downloadCount',
				sortDirection: 'asc'
			})
		).toEqual({
			search: 'time',
			categoryId: ['c1', 'c2'],
			status: [PluginStatus.ACTIVE],
			type: [PluginType.DESKTOP],
			license: ['MIT'],
			minPrice: 0,
			maxPrice: 0,
			minDownloads: 5,
			isFeatured: true,
			isVerified: true,
			sortBy: 'downloadCount',
			sortDirection: 'ASC'
		});
	});

	it('covers the last day of the date range', () => {
		const { uploadedAfter, uploadedBefore } = toPluginSearchParams({
			dateRange: { from: new Date(2026, 0, 1), to: new Date(2026, 0, 31) }
		});
		expect(uploadedAfter).toBe(new Date(2026, 0, 1).toISOString());
		expect(uploadedBefore).toBe(new Date(2026, 0, 31, 23, 59, 59, 999).toISOString());
	});

	it('leaves out what is not set, and sorts by downloads as the form shows', () => {
		expect(toPluginSearchParams({ search: '', categories: [], verified: false })).toEqual({
			sortBy: 'downloadCount',
			sortDirection: 'DESC'
		});
	});
});
