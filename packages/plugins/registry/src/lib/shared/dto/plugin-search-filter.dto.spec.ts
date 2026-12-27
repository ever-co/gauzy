// The base query DTO is not what is tested here, and brings the entity graph with it
jest.mock('@gauzy/core', () => ({ BaseQueryDTO: class BaseQueryDTO {} }));

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PluginSearchFilterDTO } from './plugin-search-filter.dto';

const CATEGORY = '7b000000-0000-4000-8000-000000000001';

/** Reads a parsed query string as the route's validation pipe does. */
const read = (query: Record<string, unknown>) => {
	const dto = plainToInstance(PluginSearchFilterDTO, query);
	const errors = validateSync(dto, { whitelist: true, forbidNonWhitelisted: true });
	return { dto, invalid: errors.map(({ property }) => property) };
};

describe('PluginSearchFilterDTO', () => {
	it('accepts every filter of the marketplace', () => {
		const { dto, invalid } = read({
			type: ['DESKTOP', 'WEB'],
			status: ['ACTIVE'],
			categoryId: [CATEGORY],
			license: ['MIT', 'AGPL-3.0'],
			minPrice: '0',
			maxPrice: '50',
			minDownloads: '5',
			uploadedAfter: '2026-01-01T00:00:00.000Z',
			isFeatured: 'true',
			isVerified: 'true',
			sortBy: 'status',
			sortDirection: 'ASC'
		});
		expect(invalid).toEqual([]);
		expect(dto).toMatchObject({ minPrice: 0, maxPrice: 50, isFeatured: true, isVerified: true });
		expect(dto.uploadedAfter).toEqual(new Date('2026-01-01T00:00:00.000Z'));
	});

	it('still accepts single values', () => {
		expect(read({ type: 'DESKTOP', status: 'ACTIVE', categoryId: CATEGORY, license: 'MIT' }).invalid).toEqual([]);
	});

	it.each(['', ' ', ['']])('takes the empty value %j as no filter', (empty) => {
		const names = [
			'type',
			'status',
			'isActive',
			'categoryId',
			'license',
			'tags',
			'uploadedById',
			'uploadedAfter',
			'uploadedBefore',
			'downloadedAfter',
			'downloadedBefore',
			'minDownloads',
			'maxDownloads',
			'hasInstallations',
			'isVerified',
			'isFeatured',
			'minPrice',
			'maxPrice'
		];
		const { dto, invalid } = read(Object.fromEntries(names.map((name) => [name, empty])));

		expect(invalid).toEqual([]);
		expect(Object.values(dto).filter((value) => value !== undefined)).toEqual([]);
	});

	it('takes false, 0 and a list as filters', () => {
		expect(read({ isVerified: 'false', maxPrice: '0' }).dto).toMatchObject({ isVerified: false, maxPrice: 0 });
		expect(read({ license: ['MIT'], tags: ['time'] }).dto).toMatchObject({ license: ['MIT'], tags: ['time'] });
	});

	it('refuses an invalid value, alone or in a list', () => {
		expect(read({ type: 'NOPE' }).invalid).toEqual(['type']);
		expect(read({ status: ['ACTIVE', 'NOPE'] }).invalid).toEqual(['status']);
		expect(read({ categoryId: [CATEGORY, 'nope'] }).invalid).toEqual(['categoryId']);
		expect(read({ uploadedAfter: 'nope', minPrice: '-1' }).invalid.sort()).toEqual(['minPrice', 'uploadedAfter']);
		expect(read({ license: [{ like: 'MIT' }] }).invalid).toEqual(['license']);
		expect(read({ maxPrice: 'nope', minDownloads: '-1' }).invalid.sort()).toEqual(['maxPrice', 'minDownloads']);
	});
});
