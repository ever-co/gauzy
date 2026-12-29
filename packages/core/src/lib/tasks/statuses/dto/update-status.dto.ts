import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { ITaskStatusUpdateInput } from '@gauzy/contracts';
import { TenantOrganizationBaseDTO } from './../../../core/dto';
import { TaskStatus } from '../status.entity';

/** Leaves out the same columns as `CreateStatusDTO`, which `PartialType` would otherwise accept. */
export class UpdatesStatusDTO
	extends IntersectionType(
		PartialType(TenantOrganizationBaseDTO),
		PartialType(OmitType(TaskStatus, ['isWaiting', 'isClosed', 'customerLabels']))
	)
	implements ITaskStatusUpdateInput {}
