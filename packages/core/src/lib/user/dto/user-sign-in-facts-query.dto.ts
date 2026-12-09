import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { Transform, TransformFnParams } from 'class-transformer';
import { parseToBoolean } from '@gauzy/utils';
import { IUserSignInFactsQuery } from '@gauzy/contracts';

/**
 * The optional flag of the user list routes that adds each user's sign-in facts (last sign-in, user type, the
 * invitation they joined through) to the answer. Left out, the list answers exactly as before.
 */
export class UserSignInFactsQueryDTO implements IUserSignInFactsQuery {
	@ApiPropertyOptional({ type: Boolean })
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly includeSignInFacts?: boolean;
}
