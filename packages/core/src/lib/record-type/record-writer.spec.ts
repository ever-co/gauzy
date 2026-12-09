import { Injectable, Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BaseEntityEnum, IRole, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import { RecordTypeRegistry } from './record-type.registry';
import {
	IRecordWriteResult,
	IRecordWriter,
	assertMayEditRecords,
	assertUpdatedAtVersion,
	recordWriterProviders,
	updatedAtVersionOf
} from './record-writer';
import { signInAs } from './testing/signed-in-user';

/** The error a call throws, for the assertions on its status, code and details. */
function thrownBy(call: () => void): ApiException {
	try {
		call();
	} catch (error) {
		return error as ApiException;
	}
	throw new Error('The call threw nothing');
}

afterEach(() => {
	jest.restoreAllMocks();
});

describe('assertMayEditRecords', () => {
	it('admits a caller whose role holds one of the edit permissions of the type', () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);

		expect(() => assertMayEditRecords(BaseEntityEnum.Task)).not.toThrow();
	});

	it('refuses a caller whose role holds none of them, and names them', () => {
		signInAs([PermissionsEnum.ORG_TASK_VIEW]);

		const error = thrownBy(() => assertMayEditRecords(BaseEntityEnum.Task));

		expect(error.getStatus()).toBe(403);
		expect(error.code).toBe(ApiErrorCode.PERMISSION_DENIED);
		expect(error.details).toEqual({ permissions: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT] });
	});

	it('refuses a third-party app token approved for reads only, whatever the role holds', () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT], { oauthApp: { clientId: 'acme-board', scopes: ['zap'] } });

		expect(thrownBy(() => assertMayEditRecords(BaseEntityEnum.Task)).getStatus()).toBe(403);
	});

	it('admits a third-party app token approved for writes when the role holds the permission', () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT], {
			oauthApp: { clientId: 'acme-board', scopes: ['zap', 'zap:write'] }
		});

		expect(() => assertMayEditRecords(BaseEntityEnum.Task)).not.toThrow();
	});

	it('refuses a role of another tenant rather than trust the permissions it carries', () => {
		const role = { id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f', tenantId: 'another-tenant', name: 'ADMIN' } as IRole;
		signInAs([PermissionsEnum.ORG_TASK_EDIT], { role });

		expect(thrownBy(() => assertMayEditRecords(BaseEntityEnum.Task)).getStatus()).toBe(403);
	});

	it('refuses a request without a signed-in user', () => {
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);

		expect(thrownBy(() => assertMayEditRecords(BaseEntityEnum.Task)).getStatus()).toBe(401);
	});

	it('fails on a type nothing declares', () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);

		expect(() => assertMayEditRecords('Vehicle')).toThrow('Record type "Vehicle" is not declared');
	});
});

describe('the updated-at version', () => {
	const WRITTEN_AT = new Date('2026-11-20T09:00:00.000Z');

	it('is the time of the last write', () => {
		expect(updatedAtVersionOf(WRITTEN_AT)).toBe('2026-11-20T09:00:00.000Z');
		expect(updatedAtVersionOf(undefined)).toBe('');
	});

	it('lets a write through when the caller states no version, as the update route does', () => {
		expect(() => assertUpdatedAtVersion(undefined, updatedAtVersionOf(WRITTEN_AT))).not.toThrow();
	});

	it('lets a write through on the version the caller read, however the time is spelled', () => {
		expect(() => assertUpdatedAtVersion('2026-11-20T10:00:00+01:00', updatedAtVersionOf(WRITTEN_AT))).not.toThrow();
	});

	it('refuses a stale version with 409 and both versions', () => {
		const error = thrownBy(() =>
			assertUpdatedAtVersion('2026-11-20T08:59:00.000Z', updatedAtVersionOf(WRITTEN_AT))
		);

		expect(error.getStatus()).toBe(409);
		expect(error.code).toBe(ApiErrorCode.ENTITY_VERSION_CONFLICT);
		expect(error.details).toEqual({
			expectedVersion: '2026-11-20T08:59:00.000Z',
			actualVersion: '2026-11-20T09:00:00.000Z'
		});
	});

	it('refuses a version that is no time with 400', () => {
		expect(thrownBy(() => assertUpdatedAtVersion('three', updatedAtVersionOf(WRITTEN_AT))).getStatus()).toBe(400);
	});
});

describe('the writer of a record type', () => {
	@Injectable()
	class ExpenseWriter implements IRecordWriter {
		assertCanEdit(): void {
			assertMayEditRecords(BaseEntityEnum.Expense);
		}

		async update(): Promise<IRecordWriteResult<unknown>> {
			return { record: {}, version: '' };
		}
	}

	/** The registry of an application whose modules provide the given providers. */
	async function registryWith(providers: Provider[]): Promise<RecordTypeRegistry> {
		const moduleRef = await Test.createTestingModule({ providers: [RecordTypeRegistry, ...providers] }).compile();
		return moduleRef.get(RecordTypeRegistry);
	}

	it('is the one the application binds to the type', async () => {
		const registry = await registryWith(recordWriterProviders(BaseEntityEnum.Expense, ExpenseWriter));

		expect(registry.writer(BaseEntityEnum.Expense)).toBeInstanceOf(ExpenseWriter);
	});

	it('is absent for a type whose writer no module binds', async () => {
		const registry = await registryWith(recordWriterProviders(BaseEntityEnum.Expense, ExpenseWriter));

		expect(registry.writer(BaseEntityEnum.Income)).toBeUndefined();
		expect(new RecordTypeRegistry().writer(BaseEntityEnum.Expense)).toBeUndefined();
	});
});
