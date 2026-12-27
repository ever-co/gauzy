import moment from 'moment';
import { IPluginFilter } from '../+state/stores/plugin-market.store';

/**
 * The query parameters `GET /plugins` takes for the marketplace filters. The API refuses a parameter it does not
 * declare, so the names here are those of its `PluginSearchFilterDTO`, not those of the filter form.
 *
 * @param filters - The filters applied on the marketplace.
 * @returns The parameters, without the filters that are not set.
 */
export function toPluginSearchParams(filters: IPluginFilter): Record<string, unknown> {
	const { priceRange, dateRange } = filters;

	const params: Record<string, unknown> = {
		search: filters.search,
		categoryId: filters.categories,
		status: filters.status,
		type: filters.types,
		tags: filters.tags,
		author: filters.author,
		license: filters.license,
		minDownloads: filters.minDownloads,
		minPrice: priceRange?.min,
		maxPrice: priceRange?.max,
		// The date pickers answer the start of a day: the range runs to the end of its last one
		uploadedAfter: dateRange?.from && moment(dateRange.from).startOf('day').toISOString(),
		uploadedBefore: dateRange?.to && moment(dateRange.to).endOf('day').toISOString(),
		isFeatured: filters.featured || undefined,
		isVerified: filters.verified || undefined,
		// The order the filter form shows when none is chosen
		sortBy: filters.sortBy || 'downloadCount',
		sortDirection: (filters.sortDirection || 'desc').toUpperCase()
	};

	return Object.fromEntries(
		Object.entries(params).filter(
			([, value]) =>
				value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)
		)
	);
}
