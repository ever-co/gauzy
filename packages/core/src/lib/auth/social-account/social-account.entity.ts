import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RelationId } from 'typeorm';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { IsEnum, IsNotEmpty, IsString, IsUUID } from 'class-validator';
import { ID, ISocialAccount, IUser, ProviderEnum } from '@gauzy/contracts';
import { TenantBaseEntity, User } from '../../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../../core/decorators/entity';
import { MikroOrmSocialAccountRepository } from './repository/mikro-orm-social-account.repository';

@MultiORMEntity('social_account', { mikroOrmRepository: () => MikroOrmSocialAccountRepository })
@ColumnIndex('IDX_social_account_identity_provider_account', ['identityProviderId', 'providerAccountId'], {
	unique: true
})
export class SocialAccount extends TenantBaseEntity implements ISocialAccount {
	[EntityRepositoryType]?: MikroOrmSocialAccountRepository;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsEnum(ProviderEnum, { message: 'provider `$value` must be a valid enum value' })
	@MultiORMColumn({ type: 'varchar' })
	provider: ProviderEnum;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	providerAccountId: string;

	/**
	 * The tenant's own identity provider this identity came from. Null for an identity of a social provider: a user
	 * linked through both has two rows.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	identityProviderId?: ID | null;

	/** The email address the tenant's provider gave for this identity. */
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@MultiORMColumn({ nullable: true, length: 255 })
	email?: string | null;

	/** The groups the tenant's provider gave for this identity, as it sent them. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'text', nullable: true })
	groups?: string | null;

	/** When the user last signed in through this identity. */
	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	lastSignInAt?: Date | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/**
	 * User
	 */
	@MultiORMManyToOne(() => User, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	user?: IUser;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: SocialAccount) => it.user)
	@ColumnIndex()
	@MultiORMColumn({ relationId: true })
	userId?: ID;
}
