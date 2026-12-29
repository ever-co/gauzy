/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS_METADATA, PUBLIC_METHOD_METADATA } from '@gauzy/constants';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { TermsAcceptanceController } from './terms-acceptance.controller';

describe('TermsAcceptanceController: GET /terms/pending', () => {
	const handler = TermsAcceptanceController.prototype.getPendingDocuments;
	const document = { documentId: 'tos:gauzy', version: '1.2.0', sha256: 'a'.repeat(64), locale: 'en' };

	function setup(pending: unknown[] = []) {
		const service = { pendingOfCaller: jest.fn().mockResolvedValue(pending) };

		return { service, controller: new TermsAcceptanceController(service as never) };
	}

	it('is the read /terms/pending', () => {
		expect(Reflect.getMetadata(PATH_METADATA, TermsAcceptanceController)).toBe('/terms');
		expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('/pending');
		expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
	});

	it('needs a signed-in user, and no permission, so that every role can be told', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([TenantPermissionGuard]);
		expect(Reflect.getMetadata(PUBLIC_METHOD_METADATA, handler)).toBeUndefined();
		expect(Reflect.getMetadata(PUBLIC_METHOD_METADATA, TermsAcceptanceController)).toBeUndefined();
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handler)).toBeUndefined();
	});

	it('takes the language and nothing else from the request', () => {
		const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, TermsAcceptanceController, 'getPendingDocuments');

		expect(Object.values(args)).toEqual([expect.objectContaining({ index: 0, data: 'locale' })]);
	});

	it('answers the documents the caller still has to accept', async () => {
		const { controller, service } = setup([document]);

		await expect(controller.getPendingDocuments('de')).resolves.toEqual([document]);
		expect(service.pendingOfCaller).toHaveBeenCalledWith('de');
	});

	it('answers an empty list when there is nothing to accept or the notice is off', async () => {
		const { controller } = setup();

		await expect(controller.getPendingDocuments()).resolves.toEqual([]);
	});
});

describe('TermsAcceptanceController: what a signed-in user may do for themselves', () => {
	const { accept, markSeen, acceptances } = TermsAcceptanceController.prototype;
	const NOTICE = { documentId: 'tos:gauzy', version: '1.2.0' };

	it.each([
		['/accept', accept],
		['/seen', markSeen]
	])('POST /terms%s needs a signed-in user, and no permission, so that every role can', (path, handler) => {
		expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
		expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
		expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([TenantPermissionGuard]);
		expect(Reflect.getMetadata(PUBLIC_METHOD_METADATA, handler)).toBeUndefined();
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handler)).toBeUndefined();
	});

	it('GET /terms/acceptances keeps asking for the permission to manage the own account', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, acceptances)).toEqual([TenantPermissionGuard, PermissionGuard]);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, acceptances)).toEqual([PermissionsEnum.PROFILE_EDIT]);
	});

	it('hands the notice that was shown to the service, and answers its dates', async () => {
		const dates = { firstSeenAt: '2027-01-05T09:30:00.000Z', appliesFrom: '2027-02-04' };
		const service = { markSeenByCaller: jest.fn().mockResolvedValue(dates) };

		await expect(new TermsAcceptanceController(service as never).markSeen(NOTICE)).resolves.toEqual(dates);
		expect(service.markSeenByCaller).toHaveBeenCalledWith(NOTICE);
	});
});
