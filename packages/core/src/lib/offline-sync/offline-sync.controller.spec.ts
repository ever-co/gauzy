jest.mock('../shared/guards', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {},
	FeatureFlagGuard: class FeatureFlagGuard {}
}));

jest.mock('./offline-sync.service', () => ({
	OfflineSyncService: class OfflineSyncService {}
}));

import '../core/entities/internal';

import { HttpException, HttpStatus, PipeTransform, RequestMethod } from '@nestjs/common';
import {
	GUARDS_METADATA,
	HTTP_CODE_METADATA,
	METHOD_METADATA,
	PATH_METADATA,
	PIPES_METADATA
} from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import {
	OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE,
	OFFLINE_SYNC_MAX_BATCH_SIZE,
	OfflineExceptionStatus,
	PermissionsEnum
} from '@gauzy/contracts';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { OfflineExceptionQueryDTO, OfflineOperationDTO, OfflineSyncBatchDTO } from './dto';
import { OfflineSyncController } from './offline-sync.controller';
import type { OfflineSyncService } from './offline-sync.service';

const TASK = '9c000000-0000-4000-8000-0000000000c1';
const EXCEPTION = '9c000000-0000-4000-8000-0000000000e1';

const PAYLOAD_NUL_MESSAGE = 'payload of operation "scan-000001" must not contain a NUL character in any text or key';
const NUL_IN_NESTED_TEXT = { lines: [{ bin: { code: 'BIN-A1\u0000' } }] };
const NUL_IN_NESTED_KEY = { lines: [{ bin: { 'code\u0000': 'BIN-A1' } }] };

/** The deepest a payload may be nested, itself included; MariaDB before 12 stores no JSON deeper. */
const PAYLOAD_MAX_DEPTH = 32;

/** A payload of this many levels: objects inside one another, with a text as the last level. */
function nestedTo(levels: number): Record<string, unknown> {
	let value: unknown = 'BIN-A1';
	for (let level = 1; level < levels; level += 1) {
		value = { next: value };
	}
	return value as Record<string, unknown>;
}

const OFFLINE_SYNC_PERMISSIONS = [
	PermissionsEnum.OFFLINE_OPERATIONS_SYNC,
	PermissionsEnum.OFFLINE_EXCEPTIONS_VIEW,
	PermissionsEnum.OFFLINE_EXCEPTIONS_RESOLVE
];

function controllerOver() {
	const offlineSyncService = {
		syncBatch: jest.fn().mockResolvedValue({ deviceId: 'scanner-7', results: [] }),
		findExceptions: jest.fn().mockResolvedValue({ items: [], total: 0 }),
		resolveException: jest.fn().mockResolvedValue({ id: EXCEPTION })
	};
	const controller = new OfflineSyncController(offlineSyncService as unknown as OfflineSyncService);
	return { controller, offlineSyncService };
}

function handlerOf(name: keyof OfflineSyncController): object {
	return OfflineSyncController.prototype[name] as unknown as object;
}

function operationOf(overrides: Record<string, unknown> = {}) {
	return {
		clientOperationId: 'scan-000001',
		kind: 'warehouse.pick',
		ownerId: TASK,
		sequence: 1,
		payload: { binId: 'BIN-A1', quantity: 1 },
		capturedAt: '2026-11-20T08:00:00.000Z',
		...overrides
	};
}

async function violationsOf(body: Record<string, unknown>): Promise<string[]> {
	const errors = await validate(plainToInstance(OfflineSyncBatchDTO, body), { whitelist: true });
	return errors.map((error) => error.property);
}

/** Sends a body through the upload route's own validation, then to its handler, in the order the framework does. */
async function postBatch(controller: OfflineSyncController, body: Record<string, unknown>) {
	const [pipe] = Reflect.getMetadata(PIPES_METADATA, handlerOf('syncBatch')) as PipeTransform[];
	const input = await pipe.transform(body, { type: 'body', metatype: OfflineSyncBatchDTO });
	return controller.syncBatch(input);
}

/** The refusal of an upload the route's validation stops; an upload that goes through fails the test. */
async function refusalOf(controller: OfflineSyncController, body: Record<string, unknown>): Promise<HttpException> {
	try {
		await postBatch(controller, body);
	} catch (error) {
		if (error instanceof HttpException) {
			return error;
		}
		throw error;
	}
	throw new Error('The upload went through the route validation');
}

describe('OfflineSyncController', () => {
	it('guards every route with the tenant and the role permission guards', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, OfflineSyncController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard
		]);
	});

	it.each([
		['syncBatch', RequestMethod.POST, '/batches', PermissionsEnum.OFFLINE_OPERATIONS_SYNC],
		['findExceptions', RequestMethod.GET, '/exceptions', PermissionsEnum.OFFLINE_EXCEPTIONS_VIEW],
		['resolveException', RequestMethod.POST, '/exceptions/:id/resolve', PermissionsEnum.OFFLINE_EXCEPTIONS_RESOLVE]
	] as const)('serves %s at %s %s behind its own permission', (name, method, path, permission) => {
		const handler = handlerOf(name);

		expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
		expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handler)).toEqual([permission]);
	});

	it('answers the two writes with 200, since they create no resource of their own', () => {
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('syncBatch'))).toBe(200);
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('resolveException'))).toBe(200);
	});

	it('grants the offline sync permissions to no role by default', () => {
		const granted = DEFAULT_ROLE_PERMISSIONS.flatMap((role) => role.defaultEnabledPermissions);

		expect(granted.filter((permission) => OFFLINE_SYNC_PERMISSIONS.includes(permission))).toEqual([]);
	});

	it('hands each route its input unchanged', async () => {
		const { controller, offlineSyncService } = controllerOver();
		const batch = { deviceId: 'scanner-7', operations: [operationOf()] } as OfflineSyncBatchDTO;
		const query = { ownerId: TASK, status: OfflineExceptionStatus.OPEN };
		const choice = { resolution: 'SHORT_PICK' };

		await controller.syncBatch(batch);
		await controller.findExceptions(query);
		await controller.resolveException(EXCEPTION, choice);

		expect(offlineSyncService.syncBatch.mock.calls[0][0]).toBe(batch);
		expect(offlineSyncService.findExceptions.mock.calls[0][0]).toBe(query);
		expect(offlineSyncService.resolveException).toHaveBeenCalledWith(EXCEPTION, choice);
	});

	it('accepts a well-formed batch', async () => {
		expect(await violationsOf({ deviceId: 'scanner-7', operations: [operationOf()] })).toEqual([]);
	});

	it('accepts a capture time with an explicit offset', async () => {
		const operations = [operationOf({ capturedAt: '2026-11-20T09:00:00+01:00' })];

		expect(await violationsOf({ deviceId: 'scanner-7', operations })).toEqual([]);
	});

	it('accepts a capture time in the last second of the day', async () => {
		const operations = [operationOf({ capturedAt: '2026-11-20T23:59:59Z' })];

		expect(await violationsOf({ deviceId: 'scanner-7', operations })).toEqual([]);
	});

	it.each([
		['an empty device id', { deviceId: '' }, 'deviceId'],
		['a device id ending in a NUL', { deviceId: 'scanner-7\u0000' }, 'deviceId'],
		['no operation', { operations: [] }, 'operations'],
		[
			'a client operation id too short to be a retry key',
			{ operations: [operationOf({ clientOperationId: 'a1' })] },
			'operations'
		],
		[
			'a client operation id ending in a space',
			{ operations: [operationOf({ clientOperationId: 'scan-000001 ' })] },
			'operations'
		],
		[
			'a client operation id with a space inside',
			{ operations: [operationOf({ clientOperationId: 'scan 000001' })] },
			'operations'
		],
		[
			'a client operation id ending in a NUL',
			{ operations: [operationOf({ clientOperationId: 'scan-000001\u0000' })] },
			'operations'
		],
		['an owner that is no uuid', { operations: [operationOf({ ownerId: 'task-1' })] }, 'operations'],
		['a negative sequence', { operations: [operationOf({ sequence: -1 })] }, 'operations'],
		['a capture time that is no date', { operations: [operationOf({ capturedAt: 'yesterday' })] }, 'operations'],
		[
			'a capture time on a day the calendar does not have',
			{ operations: [operationOf({ capturedAt: '2026-02-30T08:00:00Z' })] },
			'operations'
		],
		[
			'a capture time without a time zone',
			{ operations: [operationOf({ capturedAt: '2026-11-20T08:00:00' })] },
			'operations'
		],
		['a capture date without a time', { operations: [operationOf({ capturedAt: '2026-11-20' })] }, 'operations'],
		[
			'a capture time past the last hour of the day',
			{ operations: [operationOf({ capturedAt: '2026-11-20T24:00:01Z' })] },
			'operations'
		],
		[
			'a capture time past the last minute of an hour',
			{ operations: [operationOf({ capturedAt: '2026-11-20T08:60:00Z' })] },
			'operations'
		],
		[
			'a capture time past the last second of a minute',
			{ operations: [operationOf({ capturedAt: '2026-11-20T08:00:60Z' })] },
			'operations'
		],
		[
			'a capture time with an offset past the last hour',
			{ operations: [operationOf({ capturedAt: '2026-11-20T08:00:00+24:00' })] },
			'operations'
		],
		['an operation that is a list', { operations: [[]] }, 'operations'],
		[
			'a NUL in a text deep in a payload',
			{ operations: [operationOf({ payload: NUL_IN_NESTED_TEXT })] },
			'operations'
		],
		[
			'a NUL in a key deep in a payload',
			{ operations: [operationOf({ payload: NUL_IN_NESTED_KEY })] },
			'operations'
		],
		[
			'a NUL in a text of a list in a payload',
			{ operations: [operationOf({ payload: { serials: ['SN-1', 'SN-2\u0000'] } })] },
			'operations'
		],
		[
			'a NUL in a key at the top of a payload',
			{ operations: [operationOf({ payload: { '\u0000': 1 } })] },
			'operations'
		],
		[
			'half of a surrogate pair in a text deep in a payload',
			{ operations: [operationOf({ payload: { lines: [{ note: 'Box \ud83d' }] } })] },
			'operations'
		],
		[
			'half of a surrogate pair in a key of a payload',
			{ operations: [operationOf({ payload: { '\ude00code': 'BIN-A1' } })] },
			'operations'
		],
		[
			'a payload nested deeper than 32 levels',
			{ operations: [operationOf({ payload: nestedTo(PAYLOAD_MAX_DEPTH + 1) })] },
			'operations'
		],
		[
			'a client operation id holding half of a surrogate pair',
			{ operations: [operationOf({ clientOperationId: 'scan-00000\ud800' })] },
			'operations'
		],
		['a device id holding half of a surrogate pair', { deviceId: 'scanner-\udfff7' }, 'deviceId']
	])('refuses a batch with %s', async (_case, body, property) => {
		const batch = { deviceId: 'scanner-7', operations: [operationOf()], ...body };

		expect(await violationsOf(batch)).toEqual([property]);
	});

	it.each([
		['a space', 'scan-000001\t', 'clientOperationId must not contain spaces or other whitespace'],
		['a NUL', 'scan-000001\u0000', 'clientOperationId must not contain a NUL character'],
		['half of a surrogate pair', 'scan-00000\ud800', 'clientOperationId must not contain half of a surrogate pair']
	])('says why a client operation id with %s is refused', async (_case, clientOperationId, message) => {
		const body = { deviceId: 'scanner-7', operations: [operationOf({ clientOperationId })] };
		const [error] = await validate(plainToInstance(OfflineSyncBatchDTO, body), { whitelist: true });
		const [operationError] = error.children ?? [];
		const [idError] = operationError?.children ?? [];

		expect(idError?.property).toBe('clientOperationId');
		expect(Object.values(idError?.constraints ?? {})).toEqual([message]);
	});

	it('says why a device id with a NUL is refused', async () => {
		const body = { deviceId: 'scanner-7\u0000', operations: [operationOf()] };
		const [error] = await validate(plainToInstance(OfflineSyncBatchDTO, body), { whitelist: true });

		expect(error?.property).toBe('deviceId');
		expect(Object.values(error?.constraints ?? {})).toEqual(['deviceId must not contain a NUL character']);
	});

	it('names the operation whose payload holds a NUL', async () => {
		const body = { deviceId: 'scanner-7', operations: [operationOf({ payload: NUL_IN_NESTED_TEXT })] };
		const [error] = await validate(plainToInstance(OfflineSyncBatchDTO, body), { whitelist: true });
		const [operationError] = error.children ?? [];
		const [payloadError] = operationError?.children ?? [];

		expect(payloadError?.property).toBe('payload');
		expect(Object.values(payloadError?.constraints ?? {})).toEqual([PAYLOAD_NUL_MESSAGE]);
	});

	it('refuses a payload nested deeper than the call stack without overflowing it', async () => {
		let payload: Record<string, unknown> = { code: 'BIN-A1\u0000' };
		for (let depth = 0; depth < 100_000; depth += 1) {
			payload = { next: payload };
		}
		// Built as instances: the body transform that runs before validation reads a payload this deep recursively.
		const operation = Object.assign(new OfflineOperationDTO(), operationOf({ payload }));
		const batch = Object.assign(new OfflineSyncBatchDTO(), { deviceId: 'scanner-7', operations: [operation] });

		const errors = await validate(batch, { whitelist: true });

		expect(errors.map((error) => error.property)).toEqual(['operations']);
	});

	it('lets through a payload with emoji, quotes, backslashes and an escaped NUL written out', async () => {
		const { controller, offlineSyncService } = controllerOver();
		const escapedNul = '\\u0000';
		const payload = {
			note: 'Box for Marie 📦, "fragile" 🙂',
			path: 'C:\\bins\\A1',
			escapedNul,
			[`key "with" \\ and ${escapedNul}`]: [escapedNul, { nested: `quote " and ${escapedNul}` }]
		};

		await postBatch(controller, { deviceId: 'scanner-7', operations: [operationOf({ payload })] });

		expect(escapedNul).toHaveLength(6);
		expect(offlineSyncService.syncBatch.mock.calls[0][0].operations[0].payload).toEqual(payload);
	});

	it('refuses a NUL under a payload key every object already has, such as toString', async () => {
		const { controller, offlineSyncService } = controllerOver();
		const payload = JSON.parse('{ "toString": "BIN-A1\\u0000" }');

		const refusal = await refusalOf(controller, { deviceId: 'scanner-7', operations: [operationOf({ payload })] });

		expect(refusal.getResponse()).toMatchObject({ message: [`operations.0.${PAYLOAD_NUL_MESSAGE}`] });
		expect(offlineSyncService.syncBatch).not.toHaveBeenCalled();
	});

	it('hands the service a payload with keys every object already has exactly as it was sent', async () => {
		const { controller, offlineSyncService } = controllerOver();
		const payload = JSON.parse(
			'{ "binId": "BIN-A1", "toString": "BIN-A1", "valueOf": 2, "lines": [{ "hasOwnProperty": "SN-1" }] }'
		);

		await postBatch(controller, { deviceId: 'scanner-7', operations: [operationOf({ payload })] });

		expect(offlineSyncService.syncBatch.mock.calls[0][0].operations[0].payload).toEqual(payload);
	});

	it.each([
		['__proto__', 'at the top', '{ "binId": "BIN-A1", "__proto__": { "isAdmin": true } }'],
		['__proto__', 'nested', '{ "lines": [{ "bin": { "__proto__": "BIN-A1" } }] }'],
		['constructor', 'at the top', '{ "binId": "BIN-A1", "constructor": "BIN-A1" }'],
		['constructor', 'nested', '{ "lines": [{ "bin": { "constructor": { "prototype": 2 } } }] }'],
		['constructor', 'with no value', '{ "lines": [{ "constructor": null }] }'],
		['prototype', 'at the top', '{ "prototype": 0 }'],
		['prototype', 'nested', '{ "serials": [{ "prototype": "SN-1" }] }']
	])(
		'refuses a payload holding the key %s %s before the service claims or stores anything',
		async (key, _place, sent) => {
			const { controller, offlineSyncService } = controllerOver();
			const operations = [operationOf({ payload: JSON.parse(sent) })];

			const refusal = await refusalOf(controller, { deviceId: 'scanner-7', operations });

			expect(refusal.getStatus()).toBe(HttpStatus.BAD_REQUEST);
			expect(refusal.getResponse()).toMatchObject({
				message: [`operations.0.payload of operation "scan-000001" must not contain the key "${key}"`]
			});
			expect(offlineSyncService.syncBatch).not.toHaveBeenCalled();
		}
	);

	it('lets a well-formed upload through the route validation to the service', async () => {
		const { controller, offlineSyncService } = controllerOver();

		await postBatch(controller, { deviceId: 'scanner-7', operations: [operationOf()] });

		expect(offlineSyncService.syncBatch).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a device id ending in a NUL', { deviceId: 'scanner-7\u0000' }, 'deviceId must not contain a NUL character'],
		[
			'a NUL in a text deep in a payload',
			{ operations: [operationOf({ payload: NUL_IN_NESTED_TEXT })] },
			`operations.0.${PAYLOAD_NUL_MESSAGE}`
		],
		[
			'a NUL in a key deep in a payload',
			{ operations: [operationOf({ payload: NUL_IN_NESTED_KEY })] },
			`operations.0.${PAYLOAD_NUL_MESSAGE}`
		],
		[
			'half of a surrogate pair in a text of a payload, sent as JSON writes it',
			{ operations: [operationOf({ payload: JSON.parse('{ "note": "Box \\ud83d" }') })] },
			'operations.0.payload of operation "scan-000001" must not contain half of a surrogate pair in any text or key'
		],
		[
			'a payload nested deeper than 32 levels',
			{ operations: [operationOf({ payload: nestedTo(PAYLOAD_MAX_DEPTH + 1) })] },
			'operations.0.payload of operation "scan-000001" must not contain a value nested deeper than 32 levels'
		],
		[
			'a device id holding half of a surrogate pair',
			{ deviceId: JSON.parse('"scanner-\\udfff7"') },
			'deviceId must not contain half of a surrogate pair'
		]
	])('refuses an upload with %s before the service claims or stores anything', async (_case, body, message) => {
		const { controller, offlineSyncService } = controllerOver();

		const refusal = await refusalOf(controller, { deviceId: 'scanner-7', operations: [operationOf()], ...body });

		expect(refusal.getStatus()).toBe(HttpStatus.BAD_REQUEST);
		expect(refusal.getResponse()).toMatchObject({ message: [message] });
		expect(offlineSyncService.syncBatch).not.toHaveBeenCalled();
	});

	it('hands the service a payload nested 32 levels deep, with emoji whole, exactly as it was sent', async () => {
		const { controller, offlineSyncService } = controllerOver();
		const payload = { note: 'Box 📦', lines: [nestedTo(PAYLOAD_MAX_DEPTH - 2)] };

		await postBatch(controller, { deviceId: 'scanner-7', operations: [operationOf({ payload })] });

		expect(offlineSyncService.syncBatch.mock.calls[0][0].operations[0].payload).toEqual(payload);
	});

	it('refuses a batch larger than one upload may carry', async () => {
		const operations = Array.from({ length: OFFLINE_SYNC_MAX_BATCH_SIZE + 1 }, (_, index) =>
			operationOf({ clientOperationId: `scan-${String(index).padStart(6, '0')}` })
		);

		expect(await violationsOf({ deviceId: 'scanner-7', operations })).toEqual(['operations']);
	});

	it('accepts an exception page of up to 500, and refuses a larger one', async () => {
		const violations = async (take: number) => {
			const query = plainToInstance(OfflineExceptionQueryDTO, { take: String(take) });
			const errors = await validate(query, { whitelist: true });
			return errors.map((error) => error.property);
		};

		expect(await violations(OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE)).toEqual([]);
		expect(await violations(OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE + 1)).toEqual(['take']);
	});

	it('refuses an exception filter on an owner type holding a NUL, and takes the same type without it', async () => {
		const violations = async (ownerType: string) => {
			const errors = await validate(plainToInstance(OfflineExceptionQueryDTO, { ownerType }), { whitelist: true });
			return errors.map((error) => Object.values(error.constraints ?? {}));
		};

		expect(await violations('warehouse_task')).toEqual([]);
		expect(await violations('warehouse_task\u0000')).toEqual([['ownerType must not contain a NUL character']]);
	});
});
