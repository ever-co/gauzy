import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common/enums/request-method.enum';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { HubstaffSyncMode, PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlagGuard, IDEMPOTENT_METADATA_KEY, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { HubstaffRunStartDTO, HubstaffSyncController, HubstaffSyncOptionsDTO } from './hubstaff-sync.controller';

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

	it('starts and cancels runs with the edit permission, and reads them with the view permission', () => {
		const route = (name: keyof HubstaffSyncController) => ({
			method: Reflect.getMetadata(METHOD_METADATA, handlerOf(name)),
			path: Reflect.getMetadata(PATH_METADATA, handlerOf(name)),
			code: Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf(name)),
			permissions: Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf(name))
		});

		expect(route('startRun')).toEqual({
			method: RequestMethod.POST,
			path: '/:integrationId/runs',
			code: HttpStatus.ACCEPTED,
			permissions: [PermissionsEnum.INTEGRATION_EDIT]
		});
		expect(route('listRuns')).toEqual(
			expect.objectContaining({
				method: RequestMethod.GET,
				path: '/:integrationId/runs',
				permissions: [PermissionsEnum.INTEGRATION_VIEW]
			})
		);
		expect(route('getRun')).toEqual(
			expect.objectContaining({
				method: RequestMethod.GET,
				path: '/:integrationId/runs/:runId',
				permissions: [PermissionsEnum.INTEGRATION_VIEW]
			})
		);
		expect(route('cancelRun')).toEqual({
			method: RequestMethod.POST,
			path: '/:integrationId/runs/:runId/cancel',
			code: HttpStatus.OK,
			permissions: [PermissionsEnum.INTEGRATION_EDIT]
		});
	});

	it('answers a start sent again with its Idempotency-Key with the first run, and takes one without', () => {
		expect(Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, handlerOf('startRun'))).toEqual({
			scope: 'hubstaff.sync_run.start',
			resourceType: 'hubstaff_sync_run'
		});
		// Cancelling twice cancels once: that route keeps no key
		expect(Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, handlerOf('cancelRun'))).toBeUndefined();
	});

	it('hands each run route to the run service', async () => {
		const runs = {
			start: jest.fn(async () => 'started'),
			list: jest.fn(async () => 'page'),
			get: jest.fn(async () => 'run'),
			cancel: jest.fn(async () => 'cancelled')
		};
		const controller = new HubstaffSyncController({} as never, runs as never);
		const body = { hubstaffOrganizationId: '123', start: '2026-12-01', end: '2026-12-07' };

		await expect(controller.startRun('connection-1', body)).resolves.toBe('started');
		await expect(controller.startRun('connection-1', body, 'acme-december-week-1')).resolves.toBe('started');
		await expect(controller.listRuns('connection-1', '2026-12-20T10:00:00.000Z')).resolves.toBe('page');
		await expect(controller.listRuns('connection-1', ['a', 'b'] as never)).resolves.toBe('page');
		await expect(controller.getRun('connection-1', 'run-1')).resolves.toBe('run');
		await expect(controller.cancelRun('connection-1', 'run-1')).resolves.toBe('cancelled');
		expect(runs.start.mock.calls).toEqual([
			['connection-1', body, { idempotencyKey: undefined }],
			['connection-1', body, { idempotencyKey: 'acme-december-week-1' }]
		]);
		expect(runs.list.mock.calls).toEqual([
			['connection-1', '2026-12-20T10:00:00.000Z'],
			['connection-1', undefined]
		]);
		expect(runs.cancel).toHaveBeenCalledWith('connection-1', 'run-1');
	});

	it('hands each route to the sync state service', async () => {
		const states = { read: jest.fn(async () => 'state'), updateOptions: jest.fn(async () => 'changed') };
		const controller = new HubstaffSyncController(states as never, {} as never);

		await expect(controller.read('connection-1')).resolves.toBe('state');
		await expect(controller.update('connection-1', { linkClientsByName: true })).resolves.toBe('changed');
		expect(states.updateOptions).toHaveBeenCalledWith('connection-1', { linkClientsByName: true });
	});

	describe('HubstaffRunStartDTO', () => {
		const errorsOf = async (body: object) =>
			(await validate(plainToInstance(HubstaffRunStartDTO, body), { whitelist: true })).map(
				(error) => error.property
			);
		const week = { start: '2026-12-01', end: '2026-12-07' };

		it('takes a Hubstaff organization id and the first and last day', async () => {
			expect(await errorsOf({ hubstaffOrganizationId: '123', ...week })).toEqual([]);
		});

		it('takes no days, the run planning them, and whether to run full', async () => {
			expect(await errorsOf({ hubstaffOrganizationId: '123', full: true })).toEqual([]);
			expect(await errorsOf({ hubstaffOrganizationId: '123', full: 'yes', start: '' })).toEqual(['start', 'full']);
		});

		it('refuses a body without an organization, or with one that is not an id', async () => {
			expect(await errorsOf({})).toEqual(['hubstaffOrganizationId']);
			expect(await errorsOf({ hubstaffOrganizationId: 'org-1', ...week })).toEqual(['hubstaffOrganizationId']);
		});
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
