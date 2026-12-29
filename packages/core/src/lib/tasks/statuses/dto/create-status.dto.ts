import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { ITaskStatusCreateInput } from '@gauzy/contracts';
import { TaskStatus } from '../status.entity';
import { TenantOrganizationBaseDTO } from './../../../core/dto';

/** Leaves out the columns the helpdesk sets on the statuses of its support projects: no status body takes them. */
export class CreateStatusDTO
	extends IntersectionType(
		PartialType(TenantOrganizationBaseDTO),
		OmitType(TaskStatus, ['isWaiting', 'isClosed', 'customerLabels'])
	)
	implements ITaskStatusCreateInput {}
