import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IOfflineExceptionResolveInput, OFFLINE_EXCEPTION_CODE_MAX_LENGTH } from '@gauzy/contracts';

/** The choice picked for an offline exception. */
export class ResolveOfflineExceptionDTO implements IOfflineExceptionResolveInput {
	@ApiProperty({
		type: () => String,
		maxLength: OFFLINE_EXCEPTION_CODE_MAX_LENGTH,
		description: 'One of the choices the exception lists.',
		example: 'SHORT_PICK'
	})
	@IsString()
	@IsNotEmpty()
	@MaxLength(OFFLINE_EXCEPTION_CODE_MAX_LENGTH)
	readonly resolution: string;
}
