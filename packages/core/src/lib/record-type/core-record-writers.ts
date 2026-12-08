import { Injectable, NotFoundException } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { BaseEntityEnum, ITask, ITaskUpdateInput } from '@gauzy/contracts';
import { ReservedKeyValidationPipe } from '../shared/pipes/reserved-key-validation.pipe';
import { TaskUpdateCommand } from '../tasks/commands/task-update.command';
import { TaskRecordPatchDTO } from '../tasks/dto/task-record-patch.dto';
import { Task } from '../tasks/task.entity';
import { TaskService } from '../tasks/task.service';
import {
	IRecordRef,
	IRecordWriteOptions,
	IRecordWriteResult,
	IRecordWriter,
	assertMayEditRecords,
	assertUpdatedAtVersion,
	updatedAtVersionOf
} from './record-writer';

/**
 * Validates a task change as the task update route validates its body, and refuses a field the update does not
 * take instead of dropping it.
 */
const TASK_PATCH_PIPE = new ReservedKeyValidationPipe({ whitelist: true, forbidNonWhitelisted: true });

/**
 * The writer of tasks, by the rules of `PUT /tasks/:id`.
 *
 * It asks for `ALL_ORG_EDIT` or `ORG_TASK_EDIT`, validates the change with the route's own validators, reads the task
 * in the caller's tenant and organization boundary and in the organization the caller states (a task of another one
 * answers as a missing one, as `PUT /tasks/:id/status` answers it), checks the version the caller read, and writes
 * through `TaskUpdateCommand`: the task's activity, notifications, sync events and write guards follow as they do
 * for the route.
 */
@Injectable()
export class TaskRecordWriter implements IRecordWriter<ITask> {
	constructor(
		private readonly commandBus: CommandBus,
		private readonly taskService: TaskService
	) {}

	assertCanEdit(): void {
		assertMayEditRecords(BaseEntityEnum.Task);
	}

	async update(
		ref: IRecordRef,
		patch: Readonly<Record<string, unknown>>,
		options: IRecordWriteOptions = {}
	): Promise<IRecordWriteResult<ITask>> {
		this.assertCanEdit();
		const input: ITaskUpdateInput = await TASK_PATCH_PIPE.transform(patch, {
			type: 'body',
			metatype: TaskRecordPatchDTO
		});
		const task = await this.taskInOrganization(ref);
		assertUpdatedAtVersion(options.expectedVersion, updatedAtVersionOf(task.updatedAt));
		const record = await this.commandBus.execute<TaskUpdateCommand, ITask>(new TaskUpdateCommand(task.id, input));
		const written = await this.taskService.findOneByIdString(task.id, { select: { id: true, updatedAt: true } });
		return { record, version: updatedAtVersionOf(written.updatedAt) };
	}

	/** The task the reference names, when the caller reaches it and it is in the organization the caller states. */
	private async taskInOrganization(ref: IRecordRef): Promise<Task> {
		const task = await this.taskService.findOneByIdString(ref.id);
		if (task.organizationId !== ref.organizationId) {
			throw new NotFoundException('The requested record was not found');
		}
		return task;
	}
}
