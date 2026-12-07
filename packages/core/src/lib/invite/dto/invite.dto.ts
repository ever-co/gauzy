import {
	ID,
	INVITE_ADDRESS_FILE_MAX_BYTES,
	INVITE_ADDRESS_FILE_MAX_ROWS,
	InvitationExpirationEnum,
	InvitationTypeEnum
} from '@gauzy/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, ArrayNotEmpty, IsOptional, ValidateIf, IsString, IsBoolean, IsUUID, MaxLength } from 'class-validator';
import { TenantOrganizationBaseDTO } from './../../core/dto';

/**
 * Invite DTO validation
 */
export class InviteDTO extends TenantOrganizationBaseDTO {
	@ApiProperty({ type: () => Array, description: 'May be empty when a file of addresses is sent.' })
	@ValidateIf((it) => !it.addressFile)
	@ArrayNotEmpty()
	readonly emailIds: string[] = [];

	@ApiPropertyOptional({ type: () => Array })
	@ValidateIf((it) => it.inviteType === InvitationTypeEnum.TEAM)
	@ArrayNotEmpty()
	readonly teamIds: string[] = [];

	@ApiProperty({ type: () => String, enum: InvitationTypeEnum })
	@IsEnum(InvitationTypeEnum)
	readonly inviteType: InvitationTypeEnum;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	readonly startedWorkOn: Date;

	@ApiPropertyOptional({ type: () => String, enum: InvitationExpirationEnum })
	@IsOptional()
	@IsEnum(InvitationExpirationEnum)
	readonly invitationExpirationPeriod: InvitationExpirationEnum;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	readonly fullName: string;

	@ApiPropertyOptional({ type: () => String })
	readonly callbackUrl: string;

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	readonly isTeamManager?: boolean;

	@ApiPropertyOptional({
		type: () => String,
		description: `The text of a file of addresses: one per line, or the rows of a CSV file. At most ${INVITE_ADDRESS_FILE_MAX_ROWS} addresses and ${INVITE_ADDRESS_FILE_MAX_BYTES} bytes.`
	})
	@IsOptional()
	@IsString()
	@MaxLength(INVITE_ADDRESS_FILE_MAX_BYTES)
	readonly addressFile?: string;

	@ApiPropertyOptional({ type: () => String, description: 'The access profile whose role the invitations grant.' })
	@IsOptional()
	@IsUUID()
	readonly accessProfileId?: ID;

	@ApiPropertyOptional({ type: () => Boolean, default: false, description: 'Answers the result of each address.' })
	@IsOptional()
	@IsBoolean()
	readonly reportPerAddress?: boolean;
}
