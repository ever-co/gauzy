import 'reflect-metadata';

jest.mock('@gauzy/core', () => ({
	SeederModule: class {},
	shareRowsWithEveryTenant: jest.fn()
}));
jest.mock('./changelog.module', () => ({ ChangelogModule: class {} }));
jest.mock('./changelog.entity', () => ({ Changelog: class Changelog {} }));
jest.mock('./changelog-seeder.service', () => ({ ChangelogSeederService: class {} }));

import { shareRowsWithEveryTenant } from '@gauzy/core';
import { Changelog } from './changelog.entity';
import './changelog.plugin';

describe('ChangelogPlugin', () => {
	it('shares the entries of the platform, which an export adds to those of the tenant', () => {
		expect(shareRowsWithEveryTenant).toHaveBeenCalledWith(Changelog);
	});
});
