import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

/**
 * The current password of the caller, for a change of their own password or address. Checked whenever it is sent;
 * required only where `ACCOUNT_CHANGE_REQUIRES_PASSWORD` is on.
 */
export class CurrentPasswordDTO {
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	readonly currentPassword?: string;
}
