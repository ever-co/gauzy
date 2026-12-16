import { ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsDateString,
	IsNotEmpty,
	IsOptional,
	IsString,
	MaxLength,
	Validate,
	ValidateNested,
	ValidatorConstraint,
	ValidatorConstraintInterface
} from 'class-validator';
import { Type } from 'class-transformer';
import { isUUID } from 'class-validator';
import {
	IOrganizationSprintCompleteInput,
	IOrganizationSprintNextInput,
	IOrganizationSprintPlannedHours,
	OrganizationSprintRollOverTarget
} from '@gauzy/contracts';
import { TenantOrganizationBaseDTO } from '../../core/dto';
import { IsPlannedHours } from '../planned-hours.validator';

/** `next`, `backlog` or a sprint id. */
@ValidatorConstraint({ name: 'rollOverTarget', async: false })
class RollOverTargetConstraint implements ValidatorConstraintInterface {
	validate(value: unknown): boolean {
		return value === 'next' || value === 'backlog' || (typeof value === 'string' && isUUID(value));
	}

	defaultMessage(): string {
		return 'moveTo must be "next", "backlog" or a sprint id';
	}
}

/** [GARD] The sprint a completion starts. */
export class NextOrganizationSprintDTO implements IOrganizationSprintNextInput {
	@ApiPropertyOptional({ type: () => String })
	@IsString()
	@IsNotEmpty()
	@MaxLength(255)
	readonly name: string;

	@ApiPropertyOptional({ type: () => String, format: 'date-time' })
	@IsDateString()
	readonly startDate: string;

	@ApiPropertyOptional({ type: () => String, format: 'date-time' })
	@IsDateString()
	readonly endDate: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(2000)
	readonly goal?: string | null;

	@ApiPropertyOptional({ type: () => Object, description: 'The hours each person is planned to work: employee id → hours' })
	@IsOptional()
	@IsPlannedHours()
	readonly plannedHours?: IOrganizationSprintPlannedHours | null;
}

/**
 * Completing a sprint: where its unfinished tasks go.
 */
export class CompleteOrganizationSprintDTO extends TenantOrganizationBaseDTO implements IOrganizationSprintCompleteInput {
	@ApiPropertyOptional({
		type: () => String,
		description: '"next" (default): the next sprint, created when there is none; "backlog"; or a sprint id'
	})
	@IsOptional()
	@IsString()
	@Validate(RollOverTargetConstraint)
	readonly moveTo?: OrganizationSprintRollOverTarget;

	@ApiPropertyOptional({
		type: () => NextOrganizationSprintDTO,
		description: '[GARD] With moveTo "next": the sprint to start, created with these values'
	})
	@IsOptional()
	@ValidateNested()
	@Type(() => NextOrganizationSprintDTO)
	readonly next?: NextOrganizationSprintDTO;
}
