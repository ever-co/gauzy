import { NotFoundException } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { CommandBus } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import { BaseEntityEnum, ITaskUpdateInput, PermissionsEnum, TaskStatusEnum } from '@gauzy/contracts';
import { TaskUpdateCommand } from '../tasks/commands/task-update.command';
import { TaskService } from '../tasks/task.service';
import { TaskRecordWriter } from './core-record-writers';
import { RecordTypeRegistry, recordWriterToken } from './record-type.registry';
import { recordWriterProviders } from './record-writer';
import { ACME_TENANT_ID, signInAs } from './testing/signed-in-user';

// The writer reads tasks through the task service; loading the real one would pull in the whole entity graph.
jest.mock('../tasks/task.service', () => ({ TaskService: class {} }));

const ORGANIZATION_ID = '5e4d3c2b-1a09-4f8e-9d7c-6b5a49382716';
const TASK_ID = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
const READ_AT = new Date('2026-11-20T09:00:00.000Z');
const WRITTEN_AT = new Date('2026-11-20T09:05:00.000Z');

/** The "Prepare the Acme offer" task, as Marie read it. */
const TASK = {
	id: TASK_ID,
	tenantId: ACME_TENANT_ID,
	organizationId: ORGANIZATION_ID,
	title: 'Prepare the Acme offer',
	updatedAt: READ_AT
};

const REF = { recordType: BaseEntityEnum.Task, id: TASK_ID, organizationId: ORGANIZATION_ID };

/** A writer over a task service that holds the task, and a command bus that records what it is asked to run. */
function writerOver(task: object = TASK) {
	const execute = jest.fn().mockResolvedValue({ ...TASK, status: TaskStatusEnum.IN_PROGRESS, updatedAt: WRITTEN_AT });
	const findOneByIdString = jest
		.fn()
		.mockResolvedValueOnce(task)
		.mockResolvedValueOnce({ id: TASK_ID, updatedAt: WRITTEN_AT });
	const writer = new TaskRecordWriter(
		{ execute } as unknown as CommandBus,
		{
			findOneByIdString
		} as unknown as TaskService
	);
	return { writer, execute, findOneByIdString };
}

/** The status and the reason a write was refused with. */
async function refusalOf(write: Promise<unknown>): Promise<{ status: number; response: unknown }> {
	try {
		await write;
	} catch (error) {
		const refused = error as NotFoundException;
		return { status: refused.getStatus(), response: refused.getResponse() };
	}
	throw new Error('The write was not refused');
}

afterEach(() => {
	jest.restoreAllMocks();
});

describe('TaskRecordWriter', () => {
	it('writes through TaskUpdateCommand on the version the caller read, and answers the new version', async () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);
		const { writer, execute } = writerOver();

		const result = await writer.update(
			REF,
			{ status: TaskStatusEnum.IN_PROGRESS },
			{ expectedVersion: READ_AT.toISOString() }
		);

		expect(execute).toHaveBeenCalledWith(
			new TaskUpdateCommand(TASK_ID, { status: TaskStatusEnum.IN_PROGRESS } as ITaskUpdateInput)
		);
		expect(result.record).toEqual(expect.objectContaining({ status: TaskStatusEnum.IN_PROGRESS }));
		expect(result.version).toBe(WRITTEN_AT.toISOString());
	});

	it('writes without a version check when the caller states none, as PUT /tasks/:id does', async () => {
		signInAs([PermissionsEnum.ALL_ORG_EDIT]);
		const { writer, execute } = writerOver();

		await writer.update(REF, { title: 'Send the Acme offer' });

		expect(execute).toHaveBeenCalledWith(
			new TaskUpdateCommand(TASK_ID, { title: 'Send the Acme offer' } as ITaskUpdateInput)
		);
	});

	it('refuses a caller who holds neither task edit permission, before reading or writing anything', async () => {
		signInAs([PermissionsEnum.ORG_TASK_VIEW]);
		const { writer, execute, findOneByIdString } = writerOver();

		const refusal = await refusalOf(writer.update(REF, { status: TaskStatusEnum.IN_PROGRESS }));

		expect(refusal.status).toBe(403);
		expect(findOneByIdString).not.toHaveBeenCalled();
		expect(execute).not.toHaveBeenCalled();
	});

	it('refuses a stale version with 409 and the current one, and writes nothing', async () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);
		const { writer, execute } = writerOver({ ...TASK, updatedAt: WRITTEN_AT });

		const refusal = await refusalOf(
			writer.update(REF, { status: TaskStatusEnum.IN_PROGRESS }, { expectedVersion: READ_AT.toISOString() })
		);

		expect(refusal.status).toBe(409);
		expect(execute).not.toHaveBeenCalled();
	});

	it('answers a task of another organization as a missing one, and writes nothing', async () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);
		const { writer, execute } = writerOver({ ...TASK, organizationId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' });

		const refusal = await refusalOf(writer.update(REF, { status: TaskStatusEnum.IN_PROGRESS }));

		expect(refusal.status).toBe(404);
		expect(execute).not.toHaveBeenCalled();
	});

	it.each([['organizationId'], ['tenantId']])(
		'refuses a change of the task %s, which would move it',
		async (field) => {
			signInAs([PermissionsEnum.ORG_TASK_EDIT]);
			const { writer, execute } = writerOver();

			const refusal = await refusalOf(writer.update(REF, { [field]: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' }));

			expect(refusal.status).toBe(400);
			expect(execute).not.toHaveBeenCalled();
		}
	);

	it('refuses a value the task update route refuses', async () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);
		const { writer, execute } = writerOver();

		const refusal = await refusalOf(writer.update(REF, { title: 42 }));

		expect(refusal.status).toBe(400);
		expect(execute).not.toHaveBeenCalled();
	});

	it('refuses a key the task update route would drop without a word, naming it as the route does', async () => {
		signInAs([PermissionsEnum.ORG_TASK_EDIT]);
		const { writer, execute } = writerOver();

		const write = writer.update(REF, JSON.parse('{ "title": "Send the Acme offer", "toString": "x" }'));

		await expect(write).rejects.toMatchObject({
			code: 'VALIDATION_RESERVED_KEY',
			details: { key: 'toString', path: 'toString', location: 'body' }
		});
		expect(execute).not.toHaveBeenCalled();
	});

	it.each([['status'], ['title']])(
		'refuses to clear the task %s, which the task update route refuses too',
		async (field) => {
			signInAs([PermissionsEnum.ORG_TASK_EDIT]);
			const { writer, execute } = writerOver();

			const refusal = await refusalOf(writer.update(REF, { [field]: null }));

			expect(refusal.status).toBe(400);
			expect(execute).not.toHaveBeenCalled();
		}
	);

	it('is the writer the registry answers for tasks once a module binds it', async () => {
		const moduleRef = await Test.createTestingModule({
			providers: [
				RecordTypeRegistry,
				{ provide: CommandBus, useValue: {} },
				{ provide: TaskService, useValue: {} },
				...recordWriterProviders(BaseEntityEnum.Task, TaskRecordWriter)
			]
		}).compile();

		expect(moduleRef.get(RecordTypeRegistry).writer(BaseEntityEnum.Task)).toBeInstanceOf(TaskRecordWriter);
	});

	it('is bound by the task module, which hosts the update command it writes through', async () => {
		const { TaskModule } = await import('../tasks/task.module');

		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TaskModule)).toEqual(
			expect.arrayContaining([
				TaskRecordWriter,
				{ provide: recordWriterToken(BaseEntityEnum.Task), useExisting: TaskRecordWriter }
			])
		);
	});
});
