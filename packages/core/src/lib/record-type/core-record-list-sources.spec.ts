import { BaseEntityEnum, PermissionsEnum, REALTIME_STREAMED_EVENTS } from '@gauzy/contracts';
import { taskQuerySchema } from '../tasks/task.query-schema';
import { IRecordReader, READS_NOTHING } from './record-access';
import { RecordTypeRegistry } from './record-type.registry';

const TENANT_ID = '2d4f6a8c-1b3e-4c5d-9e7f-0a1b2c3d4e5f';
const ORGANIZATION_ID = '7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918';

/** Marie, an employee of Acme who reads the tasks of her organization. */
const MARIE: IRecordReader = {
	tenantId: TENANT_ID,
	organizationBoundary: { organizationId: ORGANIZATION_ID },
	permissions: [PermissionsEnum.ORG_TASK_VIEW]
};

const registry = new RecordTypeRegistry();
const taskList = registry.listSource(BaseEntityEnum.Task);

describe('the core list sources', () => {
	it('gives tasks a shared list titled and nested by fields of their query schema', () => {
		expect(taskList?.titleField).toBe('title');
		expect(taskList?.parentField).toBe('parentId');
		expect(taskQuerySchema.selectable).toEqual(expect.arrayContaining(['title', 'parentId']));
	});

	it('listens to the task events the real-time channel streams', () => {
		expect(taskList?.events).toEqual(['task.created', 'task.updated', 'task.deleted']);
		expect(REALTIME_STREAMED_EVENTS).toEqual(expect.arrayContaining([...(taskList?.events ?? [])]));
	});

	it.each(registry.get(BaseEntityEnum.Task)?.permissions.view ?? [])(
		'opens the task list to a holder of %s, the permission of the task list route',
		async (permission) => {
			const scope = await taskList?.readScope({ ...MARIE, permissions: [permission] });

			expect(scope?.reads).toBe('WHERE');
		}
	);

	it('reads no task for a caller who may only edit tasks', async () => {
		const scope = await taskList?.readScope({ ...MARIE, permissions: [PermissionsEnum.ORG_TASK_EDIT] });

		expect(scope).toEqual(READS_NOTHING);
	});

	it("keeps a reader to her tenant's tasks inside her organization boundary", async () => {
		const scope = await taskList?.readScope(MARIE);

		expect(scope).toEqual({
			reads: 'WHERE',
			filter: {
				kind: 'and',
				children: [
					{ kind: 'condition', path: ['tenantId'], op: 'eq', value: TENANT_ID },
					{
						kind: 'or',
						children: [
							{ kind: 'condition', path: ['organizationId'], op: 'eq', value: ORGANIZATION_ID },
							{ kind: 'condition', path: ['organizationId'], op: 'isNull', value: true }
						]
					}
				]
			}
		});
	});
});
