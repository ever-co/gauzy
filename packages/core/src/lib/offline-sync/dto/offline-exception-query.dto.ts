import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, NotContains } from 'class-validator';
import {
	ID,
	IOfflineExceptionFindInput,
	OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE,
	OFFLINE_EXCEPTIONS_PAGE_SIZE,
	OFFLINE_OWNER_TYPE_MAX_LENGTH,
	OfflineExceptionStatus
} from '@gauzy/contracts';

/** The narrowing a list of offline exceptions accepts. The tenant and the organization come from the credential. */
export class OfflineExceptionQueryDTO implements IOfflineExceptionFindInput {
	@ApiPropertyOptional({ type: () => String, maxLength: OFFLINE_OWNER_TYPE_MAX_LENGTH, example: 'warehouse_task' })
	@IsOptional()
	@IsString()
	@MaxLength(OFFLINE_OWNER_TYPE_MAX_LENGTH)
	// PostgreSQL takes no NUL in a text parameter, so the list would fail with a server error rather than find nothing.
	@NotContains('\u0000', { message: 'ownerType must not contain a NUL character' })
	readonly ownerType?: string;

	@ApiPropertyOptional({ type: () => String, description: 'The record the exceptions were raised on.' })
	@IsOptional()
	@IsUUID()
	readonly ownerId?: ID;

	@ApiPropertyOptional({ enum: OfflineExceptionStatus })
	@IsOptional()
	@IsEnum(OfflineExceptionStatus)
	readonly status?: OfflineExceptionStatus;

	@ApiPropertyOptional({
		type: () => Number,
		minimum: 1,
		maximum: OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE,
		default: OFFLINE_EXCEPTIONS_PAGE_SIZE
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE)
	readonly take?: number;

	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(0)
	readonly skip?: number;
}
