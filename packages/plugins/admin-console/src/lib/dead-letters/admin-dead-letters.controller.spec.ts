/**
 * The guards and permissions of every dead-letter route, read from the decorators Nest applies, what each route
 * hands the dead-letter service, and what the request bodies accept.
 *
 * `@gauzy/core` is the kernel pieces the services use, the permissions and validation decorators, the operator rule,
 * a request context the cases set, and stand-ins for the guards and the id pipe: its barrel boots the whole
 * application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	Permissions: jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator').Permissions,
	UseValidationPipe: jest.requireActual('@gauzy/core/src/lib/shared/pipes/use-validation.pipe').UseValidationPipe,
	RequestContext: { currentUserId: jest.fn(() => '6f1c2a40-0000-4000-8000-000000000001'), hasRole: jest.fn() },
	TenantPermissionGuard: class TenantPermissionGuard {},
	PermissionGuard: class PermissionGuard {},
	FeatureFlagGuard: class FeatureFlagGuard {},
	TenantSettingService: class TenantSettingService {},
	UUIDValidationPipe: class UUIDValidationPipe {}
}));
jest.mock('@gauzy/scheduler', () => ({ SchedulerQueueService: class SchedulerQueueService {} }));

import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminDeadLettersController } from './admin-dead-letters.controller';
import { AdminDeadLettersService } from './admin-dead-letters.service';
import {
	AdminDeadLetterDiscardDTO,
	AdminDeadLetterSelectionDTO,
	DEAD_LETTER_SELECTION_MAX
} from './dto/admin-dead-letter.dto';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const LETTER = '00000000-0000-4000-8000-000000000001';
const OTHER_LETTER = '00000000-0000-4000-8000-000000000002';
const HANDLERS = ['list', 'detail', 'replay', 'discard'] as const;

function handlerOf(name: (typeof HANDLERS)[number]) {
	return AdminDeadLettersController.prototype[name];
}

/** The permissions a route requires: its own, or the controller's when it states none. */
function permissionsOf(name: (typeof HANDLERS)[number]): string[] {
	const own = Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf(name));
	return own ?? Reflect.getMetadata(PERMISSIONS_METADATA, AdminDeadLettersController);
}

/** The properties a request body is refused on. */
async function refusedFields<T extends object>(type: new () => T, body: object): Promise<string[]> {
	const errors = await validate(plainToInstance(type, body), { whitelist: true });
	return errors.map((error) => error.property);
}

function controllerOver() {
	const deadLetters = {
		list: jest.fn(async () => ({ items: [], total: 0 })),
		findOne: jest.fn(async () => ({})),
		replay: jest.fn(async () => ({})),
		discard: jest.fn(async () => ({}))
	};
	const controller = new AdminDeadLettersController(deadLetters as unknown as AdminDeadLettersService);
	return { controller, deadLetters };
}

describe('AdminDeadLettersController', () => {
	it('guards every route with the tenant, the permission, the console feature and the operator, in that order', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, AdminDeadLettersController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard,
			InstallationOperatorGuard
		]);
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, AdminDeadLettersController))).toEqual([
			AdminConsoleFeatures.ADMIN_CONSOLE
		]);
		for (const name of HANDLERS) {
			expect({ name, guards: Reflect.getMetadata(GUARDS_METADATA, handlerOf(name)) }).toEqual({
				name,
				guards: undefined
			});
		}
	});

	it.each(HANDLERS)('requires ADMIN_JOBS_MANAGE for %s, reads included', (name) => {
		expect(permissionsOf(name)).toEqual([AdminConsolePermissions.ADMIN_JOBS_MANAGE]);
	});

	it('answers a replay and a discard 200, with what was changed and what was refused', () => {
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('replay'))).toBe(HttpStatus.OK);
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('discard'))).toBe(HttpStatus.OK);
	});

	it('hands the service the filter, the letter, the selection, the reason and the signed-in operator', async () => {
		const { controller, deadLetters } = controllerOver();

		await controller.list({ queueName: 'inbox-delivery', limit: 20 });
		await controller.detail(LETTER);
		await controller.replay({ ids: [LETTER, OTHER_LETTER] });
		await controller.discard({ ids: [LETTER], reason: 'Duplicate' });

		expect(deadLetters.list).toHaveBeenCalledWith({ queueName: 'inbox-delivery', limit: 20 });
		expect(deadLetters.findOne).toHaveBeenCalledWith(LETTER);
		expect(deadLetters.replay).toHaveBeenCalledWith([LETTER, OTHER_LETTER], MARIE);
		expect(deadLetters.discard).toHaveBeenCalledWith([LETTER], 'Duplicate', MARIE);
	});

	it('accepts a selection of distinct letter ids, from one up to a page', async () => {
		const page = Array.from(
			{ length: DEAD_LETTER_SELECTION_MAX },
			(_value, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
		);

		expect(await refusedFields(AdminDeadLetterSelectionDTO, { ids: [LETTER] })).toEqual([]);
		expect(await refusedFields(AdminDeadLetterSelectionDTO, { ids: page })).toEqual([]);
		expect(await refusedFields(AdminDeadLetterSelectionDTO, { ids: [] })).toEqual(['ids']);
		expect(await refusedFields(AdminDeadLetterSelectionDTO, { ids: [LETTER, LETTER] })).toEqual(['ids']);
		expect(await refusedFields(AdminDeadLetterSelectionDTO, { ids: ['not-an-id'] })).toEqual(['ids']);
	});

	it('refuses a selection of more distinct letters than a page holds, by its size alone', async () => {
		const overPage = Array.from(
			{ length: DEAD_LETTER_SELECTION_MAX + 1 },
			(_value, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
		);
		const errors = await validate(plainToInstance(AdminDeadLetterSelectionDTO, { ids: overPage }));

		expect(new Set(overPage).size).toBe(DEAD_LETTER_SELECTION_MAX + 1);
		expect(errors.map((error) => Object.keys(error.constraints))).toEqual([['arrayMaxSize']]);
	});

	it('refuses a discard without a reason, or with one longer than the store keeps', async () => {
		expect(await refusedFields(AdminDeadLetterDiscardDTO, { ids: [LETTER], reason: 'Duplicate' })).toEqual([]);
		expect(await refusedFields(AdminDeadLetterDiscardDTO, { ids: [LETTER] })).toEqual(['reason']);
		expect(await refusedFields(AdminDeadLetterDiscardDTO, { ids: [LETTER], reason: '' })).toEqual(['reason']);
		expect(await refusedFields(AdminDeadLetterDiscardDTO, { ids: [LETTER], reason: 'x'.repeat(256) })).toEqual([
			'reason'
		]);
	});
});
