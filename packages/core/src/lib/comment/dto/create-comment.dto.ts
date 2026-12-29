import { ApiPropertyOptional, IntersectionType, OmitType } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { ICommentCreateInput } from '@gauzy/contracts';
import { TenantOrganizationBaseDTO } from './../../core/dto';
import { MentionEmployeeIdsDTO } from '../../mention/dto';
import { Comment } from '../comment.entity';

/**
 * Create Comment data validation request DTO. A pin is not the body's to state: `UpdateCommentDTO`, which derives
 * from this one, takes none either.
 */
export class CreateCommentDTO
	extends IntersectionType(
		TenantOrganizationBaseDTO,
		OmitType(Comment, ['isPinned', 'pinnedAt']),
		MentionEmployeeIdsDTO
	)
	implements ICommentCreateInput
{
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	entityName?: string;
}
