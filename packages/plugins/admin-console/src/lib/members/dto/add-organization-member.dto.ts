import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { ID } from '@gauzy/contracts';

/** `POST /admin/organizations/:id/members`: the existing user of the tenant to add to the organization. */
export class AddOrganizationMemberDTO {
	@ApiProperty({ type: () => String, description: 'A user of the tenant.' })
	@IsUUID()
	userId: ID;
}
