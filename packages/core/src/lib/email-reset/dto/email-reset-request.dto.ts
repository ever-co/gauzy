import { IntersectionType } from '@nestjs/swagger';
import { IUserEmailInput } from '@gauzy/contracts';
import { CurrentPasswordDTO, UserEmailDTO } from '../../user/dto';

/**
 * Reset email request DTO validation
 */
export class ResetEmailRequestDTO
	extends IntersectionType(UserEmailDTO, CurrentPasswordDTO)
	implements IUserEmailInput {}
