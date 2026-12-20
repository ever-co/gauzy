import { GUARDS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { HubstaffSyncMode, PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { HubstaffSyncController, HubstaffSyncOptionsDTO } from './hubstaff-sync.controller';

const handlerOf = (name: keyof HubstaffSyncController) => HubstaffSyncController.prototype[name];

describe('HubstaffSyncController', () => {
	it('answers only behind the tenant, permission and feature guards, with FEATURE_HUBSTAFF_SYNC_RUNS', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, HubstaffSyncController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, HubstaffSyncController))).toEqual([
			'FEATURE_HUBSTAFF_SYNC_RUNS'
		]);
	});

	it('reads with the view permission and changes with the edit permission', () => {
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf('read'))).toEqual([PermissionsEnum.INTEGRATION_VIEW]);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf('update'))).toEqual([PermissionsEnum.INTEGRATION_EDIT]);
	});

	it('hands each route to the sync state service', async () => {
		const states = { read: jest.fn(async () => 'state'), updateOptions: jest.fn(async () => 'changed') };
		const controller = new HubstaffSyncController(states as never);

		await expect(controller.read('connection-1')).resolves.toBe('state');
		await expect(controller.update('connection-1', { linkClientsByName: true })).resolves.toBe('changed');
		expect(states.updateOptions).toHaveBeenCalledWith('connection-1', { linkClientsByName: true });
	});

	describe('HubstaffSyncOptionsDTO', () => {
		const errorsOf = async (body: object) =>
			(await validate(plainToInstance(HubstaffSyncOptionsDTO, body), { whitelist: true })).map((error) => error.property);

		it('accepts an empty body and options within their limits', async () => {
			expect(await errorsOf({})).toEqual([]);
			expect(
				await errorsOf({ syncMode: HubstaffSyncMode.CHANGES, updateMarginHours: 168, fullRunEveryDays: 1, linkClientsByName: false })
			).toEqual([]);
		});

		it('refuses options out of their limits or of the wrong kind', async () => {
			expect(
				await errorsOf({ syncMode: 'ALWAYS', updateMarginHours: 0, fullRunEveryDays: 31, linkClientsByName: 'yes' })
			).toEqual(['syncMode', 'updateMarginHours', 'fullRunEveryDays', 'linkClientsByName']);
			expect(await errorsOf({ updateMarginHours: 2.5 })).toEqual(['updateMarginHours']);
		});
	});
});
