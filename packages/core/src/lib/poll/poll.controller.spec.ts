import 'reflect-metadata';

jest.mock('../shared/guards', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {}
}));
jest.mock('./poll.service', () => ({ PollService: class PollService {} }));

import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { BaseEntityEnum } from '@gauzy/contracts';
import { IDEMPOTENT_METADATA_KEY } from '../idempotency/idempotency.policy';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { PollController } from './poll.controller';
import { PollService } from './poll.service';

const POLL = '64392000-0000-4000-8000-000000000001';
const THREAD = '64392000-0000-4000-8000-000000000002';

describe('PollController', () => {
	const routeOf = (handler: keyof PollController) => ({
		method: Reflect.getMetadata(METHOD_METADATA, PollController.prototype[handler]),
		path: Reflect.getMetadata(PATH_METADATA, PollController.prototype[handler])
	});

	it('serves /polls behind the tenant and permission guards, and leaves every rule to the host policy', () => {
		expect(Reflect.getMetadata(PATH_METADATA, PollController)).toBe('/polls');
		expect(Reflect.getMetadata(GUARDS_METADATA, PollController)).toEqual([TenantPermissionGuard, PermissionGuard]);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, PollController)).toBeUndefined();

		expect(routeOf('findByHost')).toEqual({ method: RequestMethod.GET, path: '/' });
		expect(routeOf('findOne')).toEqual({ method: RequestMethod.GET, path: '/:id' });
		expect(routeOf('create')).toEqual({ method: RequestMethod.POST, path: '/' });
		expect(routeOf('vote')).toEqual({ method: RequestMethod.POST, path: '/:id/vote' });
		expect(routeOf('close')).toEqual({ method: RequestMethod.POST, path: '/:id/close' });
		expect(routeOf('delete')).toEqual({ method: RequestMethod.DELETE, path: '/:id' });
	});

	it('takes an optional idempotency key on creation', () => {
		expect(Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, PollController.prototype.create)).toMatchObject({
			scope: 'poll.create',
			required: false
		});
	});

	it('hands each route to the service as it came', async () => {
		const service = {
			findByHost: jest.fn(async () => []),
			findOne: jest.fn(async () => ({ id: POLL })),
			create: jest.fn(async () => ({ id: POLL })),
			vote: jest.fn(async () => ({ id: POLL })),
			close: jest.fn(async () => ({ id: POLL })),
			delete: jest.fn(async () => undefined)
		};
		const controller = new PollController(service as unknown as PollService);
		const host = { entity: BaseEntityEnum.Comment, entityId: THREAD };
		const input = { ...host, question: 'Offsite date?', options: ['Friday', 'Monday'] };

		await controller.findByHost(host);
		await controller.findOne(POLL);
		await controller.create(input);
		await controller.vote(POLL, { optionIds: [] });
		await controller.close(POLL);
		await controller.delete(POLL);

		expect(service.findByHost).toHaveBeenCalledWith(host);
		expect(service.findOne).toHaveBeenCalledWith(POLL);
		expect(service.create).toHaveBeenCalledWith(input);
		expect(service.vote).toHaveBeenCalledWith(POLL, { optionIds: [] });
		expect(service.close).toHaveBeenCalledWith(POLL);
		expect(service.delete).toHaveBeenCalledWith(POLL);
	});
});
