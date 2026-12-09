import 'reflect-metadata';

jest.mock('../../shared/guards', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {}
}));
jest.mock('./custom-emoji.service', () => ({ CustomEmojiService: class CustomEmojiService {} }));

import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { PermissionGuard, TenantPermissionGuard } from '../../shared/guards';
import { CustomEmojiController } from './custom-emoji.controller';
import { CustomEmojiService } from './custom-emoji.service';

const ACME = '64391200-0000-4000-8000-000000000001';
const EMOJI = '64391200-0000-4000-8000-000000000002';
const PICTURE = '64391200-0000-4000-8000-000000000003';

describe('CustomEmojiController', () => {
	const metadataOf = (key: string, handler: keyof CustomEmojiController) =>
		Reflect.getMetadata(key, CustomEmojiController.prototype[handler]);

	it('serves /custom-emoji behind the tenant and permission guards', () => {
		expect(Reflect.getMetadata(PATH_METADATA, CustomEmojiController)).toBe('/custom-emoji');
		expect(Reflect.getMetadata(GUARDS_METADATA, CustomEmojiController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard
		]);
		expect(metadataOf(METHOD_METADATA, 'findAll')).toBe(RequestMethod.GET);
		expect(metadataOf(METHOD_METADATA, 'findOne')).toBe(RequestMethod.GET);
		expect(metadataOf(METHOD_METADATA, 'create')).toBe(RequestMethod.POST);
		expect(metadataOf(METHOD_METADATA, 'archive')).toBe(RequestMethod.DELETE);
		expect(metadataOf(PATH_METADATA, 'archive')).toBe('/:id');
	});

	it('lets every member read, and only the discussions managers add and archive, chat managers not included', () => {
		const managers = ['DISCUSSIONS_MANAGE'];

		expect(Reflect.getMetadata(PERMISSIONS_METADATA, CustomEmojiController)).toBeUndefined();
		expect(metadataOf(PERMISSIONS_METADATA, 'findAll')).toBeUndefined();
		expect(metadataOf(PERMISSIONS_METADATA, 'findOne')).toBeUndefined();
		expect(metadataOf(PERMISSIONS_METADATA, 'create')).toEqual(managers);
		expect(metadataOf(PERMISSIONS_METADATA, 'archive')).toEqual(managers);
	});

	it('hands each route to the service as it came', async () => {
		const service = {
			findAll: jest.fn(async () => []),
			findOne: jest.fn(async () => ({ id: EMOJI })),
			create: jest.fn(async () => ({ id: EMOJI })),
			archive: jest.fn(async () => ({ id: EMOJI }))
		};
		const controller = new CustomEmojiController(service as unknown as CustomEmojiService);
		const input = { organizationId: ACME, shortcode: 'party', fileId: PICTURE };

		await controller.findAll({ organizationId: ACME, includeArchived: true });
		await controller.findOne(EMOJI);
		await controller.create(input);
		await controller.archive(EMOJI);

		expect(service.findAll).toHaveBeenCalledWith({ organizationId: ACME, includeArchived: true });
		expect(service.findOne).toHaveBeenCalledWith(EMOJI);
		expect(service.create).toHaveBeenCalledWith(input);
		expect(service.archive).toHaveBeenCalledWith(EMOJI);
	});
});
