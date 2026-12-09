import { OmitType, PartialType } from '@nestjs/swagger';
import { UpdateTaskDTO } from './update-task.dto';

/**
 * A change to a task from its record writer: any field the task update takes, none of them required, and never the
 * tenant or the organization, so a writer changes a task where it is.
 *
 * A field left out stays optional, but `null` still meets the field's own validators (`skipNullProperties: false`),
 * exactly as on `PUT /tasks/:id`: a required field such as `status` or `title` refuses `null`, and a field the task
 * update marks optional still takes it.
 */
export class TaskRecordPatchDTO extends PartialType(
	OmitType(UpdateTaskDTO, ['tenant', 'tenantId', 'organization', 'organizationId'] as const),
	{ skipNullProperties: false }
) {}
