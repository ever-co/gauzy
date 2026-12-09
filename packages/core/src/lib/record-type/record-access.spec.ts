import { PermissionsEnum } from '@gauzy/contracts';
import { IRecordReader, READS_NOTHING, holdsAnyPermission, organizationReadScope } from './record-access';

const TENANT_ID = '6b1e2f40-3c5d-4a7e-8f90-1a2b3c4d5e6f';
const ORGANIZATION_ID = '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f';

/** Marie, an employee of Acme, confined to the organization of her token. */
const MARIE: IRecordReader = {
	tenantId: TENANT_ID,
	organizationBoundary: { organizationId: ORGANIZATION_ID },
	permissions: [PermissionsEnum.ORG_TASK_VIEW]
};

const readTasks = organizationReadScope([PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]);

const TENANT_CONDITION = { kind: 'condition', path: ['tenantId'], op: 'eq', value: TENANT_ID };
const WITHOUT_ORGANIZATION = { kind: 'condition', path: ['organizationId'], op: 'isNull', value: true };

describe('holdsAnyPermission', () => {
	it('is enough to hold one permission of the list', () => {
		expect(
			holdsAnyPermission(
				[PermissionsEnum.ORG_TASK_EDIT],
				[PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT]
			)
		).toBe(true);
	});

	it('refuses a caller who holds none of them', () => {
		expect(
			holdsAnyPermission(
				[PermissionsEnum.ORG_TASK_VIEW],
				[PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT]
			)
		).toBe(false);
	});

	it('asks nothing of a type whose routes ask for no permission', () => {
		expect(holdsAnyPermission([], [])).toBe(true);
	});
});

describe('organizationReadScope', () => {
	it('reads nothing for a reader without the view permissions', async () => {
		const scope = await readTasks({ ...MARIE, permissions: [PermissionsEnum.ORG_CONTACT_VIEW] });

		expect(scope).toEqual(READS_NOTHING);
	});

	it("keeps a confined reader to her tenant, her organization and the tenant's rows without one", async () => {
		expect(await readTasks(MARIE)).toEqual({
			reads: 'WHERE',
			filter: {
				kind: 'and',
				children: [
					TENANT_CONDITION,
					{
						kind: 'or',
						children: [
							{ kind: 'condition', path: ['organizationId'], op: 'eq', value: ORGANIZATION_ID },
							WITHOUT_ORGANIZATION
						]
					}
				]
			}
		});
	});

	it('keeps a reader whose token names no organization to the rows without one', async () => {
		const scope = await readTasks({ ...MARIE, organizationBoundary: { organizationId: null } });

		expect(scope).toEqual({
			reads: 'WHERE',
			filter: { kind: 'and', children: [TENANT_CONDITION, WITHOUT_ORGANIZATION] }
		});
	});

	it('keeps a tenant administrator, who reaches every organization, to the tenant', async () => {
		const scope = await readTasks({ ...MARIE, organizationBoundary: null });

		expect(scope).toEqual({ reads: 'WHERE', filter: TENANT_CONDITION });
	});
});
