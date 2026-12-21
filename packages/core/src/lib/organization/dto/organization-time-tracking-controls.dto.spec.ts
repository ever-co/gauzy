/**
 * 🛑 This import must stay FIRST: the organization DTOs pick from the entity, which reaches the decorator graph.
 */
import '../../core/entities/internal';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOrganizationDTO } from './create-organization.dto';
import { UpdateOrganizationDTO } from './update-organization.dto';

/**
 * The organization's time tracking controls reach the create and update requests, which validate them as booleans
 * and keep them through the whitelist.
 */
describe('the time tracking controls in the organization requests', () => {
	const SETTINGS = { timeFollowsTaskProject: true, allowWebTimer: false, measureActivityLevel: false };

	it.each([
		['create', CreateOrganizationDTO],
		['update', UpdateOrganizationDTO]
	])('the %s request keeps the three settings through the whitelist', async (_, dto) => {
		const request = plainToInstance(dto, { ...SETTINGS });
		const errors = await validate(request, { whitelist: true, skipMissingProperties: true });

		expect(errors.map(({ property }) => property)).toEqual([]);
		expect(request).toMatchObject(SETTINGS);
	});

	it.each([
		['create', CreateOrganizationDTO],
		['update', UpdateOrganizationDTO]
	])('the %s request refuses settings that are not booleans', async (_, dto) => {
		const request = plainToInstance(dto, {
			timeFollowsTaskProject: 'x',
			allowWebTimer: 'no',
			measureActivityLevel: 1
		});
		const errors = await validate(request, { whitelist: true, skipMissingProperties: true });

		expect(errors.map(({ property }) => property).sort()).toEqual([
			'allowWebTimer',
			'measureActivityLevel',
			'timeFollowsTaskProject'
		]);
	});

	it.each([
		['create', CreateOrganizationDTO],
		['update', UpdateOrganizationDTO]
	])('the %s request refuses null for each setting, validated as the API validates it', async (_, dto) => {
		const request = plainToInstance(dto, {
			timeFollowsTaskProject: null,
			allowWebTimer: null,
			measureActivityLevel: null
		});
		// The API's pipe neither skips missing properties nor whitelists here: the other fields' errors are left aside
		const errors = await validate(request);

		const refused = errors
			.filter(({ property }) => property in SETTINGS)
			.map(({ property, constraints }) => [property, Object.keys(constraints ?? {})]);
		expect(refused.sort()).toEqual([
			['allowWebTimer', ['isBoolean']],
			['measureActivityLevel', ['isBoolean']],
			['timeFollowsTaskProject', ['isBoolean']]
		]);
	});
});
