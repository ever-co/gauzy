import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { ISigninCodeRequestInput } from '@gauzy/contracts';
import { UserEmailDTO } from '../../user/dto';

/** Asks for the sign-in code of an address by e-mail. */
export class SigninCodeRequestDTO extends UserEmailDTO implements ISigninCodeRequestInput {
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Send the code without the sign-in link. For a code that confirms an account change: using the link would spend it.'
	})
	@IsOptional()
	@IsBoolean()
	readonly codeOnly?: boolean;
}
