import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { ID, IPerformanceSetupFindInput } from '@gauzy/contracts';
import { queriedBoolean } from './performance-text.transforms';

/** Names the organization a request is about. */
export class PerformanceOrganizationQueryDTO {
	@ApiPropertyOptional({
		type: () => String,
		format: 'uuid',
		description: "The caller's current organization when left out"
	})
	@IsOptional()
	@IsUUID()
	readonly organizationId?: ID;
}

export class PerformanceSetupQueryDTO extends PerformanceOrganizationQueryDTO implements IPerformanceSetupFindInput {
	@ApiPropertyOptional({
		type: () => Boolean,
		description: 'Only the active records, or only the inactive ones; both when left out'
	})
	@IsOptional()
	@Transform(queriedBoolean)
	@IsBoolean()
	readonly isActive?: boolean;
}
