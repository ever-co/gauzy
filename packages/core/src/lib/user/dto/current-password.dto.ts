import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { IAccountChangeProof } from '@gauzy/contracts';

/**
 * What confirms a change of the caller's own password or address: their current password, or the sign-in code e-mailed
 * to their current address. Checked whenever one is sent; required only where `ACCOUNT_CHANGE_REQUIRES_PASSWORD` is on.
 */
export class CurrentPasswordDTO implements IAccountChangeProof {
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	readonly currentPassword?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	readonly currentEmailCode?: string;
}
