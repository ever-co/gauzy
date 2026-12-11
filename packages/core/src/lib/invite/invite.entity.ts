import {
	IEmployee,
	IInvite,
	InvitationTypeEnum,
	InviteStatusEnum,
	IOrganizationDepartment,
	IOrganizationContact,
	IOrganizationProject,
	IUser,
	IRole,
	IOrganizationTeam,
	ID
} from '@gauzy/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Exclude } from 'class-transformer';
import { IsBoolean, IsEmail, IsEnum, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID } from 'class-validator';
import { JoinColumn, JoinTable, RelationId } from 'typeorm';
import {
	Employee,
	OrganizationContact,
	OrganizationDepartment,
	OrganizationProject,
	OrganizationTeam,
	Role,
	TenantOrganizationBaseEntity,
	User
} from '../core/entities/internal';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToMany,
	MultiORMManyToOne,
	VirtualMultiOrmColumn
} from './../core/decorators/entity';
import { MikroOrmInviteRepository } from './repository/mikro-orm-invite.repository';
import { ExportRedacted } from '../export-import/export-redact.decorator';

@MultiORMEntity('invite', { mikroOrmRepository: () => MikroOrmInviteRepository })
export class Invite extends TenantOrganizationBaseEntity implements IInvite {
	/**
	 * Invite Token
	 */
	/** Live invite bearer token — anyone holding it can accept the invite. */
	@ExportRedacted()
	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	token: string;

	/**
	 * Invited Email
	 */
	@ApiProperty({ type: () => String })
	@IsEmail()
	@MultiORMColumn()
	email: string;

	/**
	 * Invited Full Name
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ nullable: true })
	fullName?: string;

	/**
	 * Invited Status
	 */
	@ApiProperty({ type: () => String, enum: InviteStatusEnum })
	@IsNotEmpty()
	@IsEnum(InviteStatusEnum)
	@MultiORMColumn({ type: 'varchar' })
	status: InviteStatusEnum;

	/**
	 * Expire Date
	 */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@MultiORMColumn({ nullable: true })
	expireDate: Date;

	/**
	 * Action Date
	 */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@MultiORMColumn({ nullable: true })
	actionDate?: Date;

	/**
	 * Invited Code
	 */
	@ExportRedacted()
	@Exclude({ toPlainOnly: true })
	@MultiORMColumn({ nullable: true })
	code?: string;

	/**
	 * Whether accepting the invitation makes the person a manager of its teams, as making a member a manager of a team
	 * does. False for every other invitation.
	 */
	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: Boolean, nullable: true, default: false })
	isTeamManager?: boolean;

	/**
	 * When the reminder of the invitation was sent, at the half of its life. Null until then, and for an invitation
	 * that never lapses.
	 */
	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@MultiORMColumn({ nullable: true })
	reminderSentAt?: Date;

	/**
	 * When a server claimed the reminder it is sending, so that no other server sends it too. Null once the reminder is
	 * recorded as sent or its send failed; a claim older than the lease was left by a server that stopped, and a later
	 * pass takes it over.
	 */
	@Exclude({ toPlainOnly: true })
	@MultiORMColumn({ nullable: true })
	reminderClaimedAt?: Date;

	/**
	 * The type the invitation was sent as, which picks its email and its reminder's: user, employee, candidate or team.
	 * Null for an invitation sent before the type was recorded.
	 */
	@ApiPropertyOptional({ type: () => String, enum: InvitationTypeEnum })
	@IsOptional()
	@IsEnum(InvitationTypeEnum)
	@MultiORMColumn({ type: 'varchar', nullable: true })
	inviteType?: InvitationTypeEnum;

	/**
	 * Additional Virtual Columns
	 */
	@VirtualMultiOrmColumn()
	isExpired?: boolean;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/
	/**
	 * The associated role for the invite.
	 */
	@ApiPropertyOptional({ type: () => Role })
	@IsOptional()
	@IsObject()
	@MultiORMManyToOne(() => Role, {
		nullable: true, // Indicates if the relation column value can be nullable or not.
		onDelete: 'CASCADE' // Defines the database cascade action on delete.
	})
	@JoinColumn()
	role?: IRole;

	/**
	 * The identifier for the associated role.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((invite: Invite) => invite.role)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	roleId?: ID;

	/**
	 * The user associated with this invite.
	 */
	@MultiORMManyToOne(() => User, (it) => it.invites, {
		nullable: true, // Indicates if the relation column value can be nullable or not.
		onDelete: 'SET NULL' // Defines the database cascade action on delete.
	})
	@JoinColumn()
	user?: IUser;

	/**
	 * The identifier of the associated user.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((invite: Invite) => invite.user)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	userId?: ID;

	/**
	 * The user who issued the invite.
	 */
	@MultiORMManyToOne(() => User, {
		nullable: true, // Indicates if the relation column value can be nullable or not.
		onDelete: 'CASCADE' // Defines the database cascade action on delete.
	})
	@JoinColumn()
	invitedByUser?: IUser;

	/**
	 * The identifier of the user who issued the invite.
	 */
	@RelationId((invite: Invite) => invite.invitedByUser)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	invitedByUserId?: ID;

	/**
	 * The member without an account this invitation hands over (a claim): accepting it moves that member's time and
	 * memberships to the person who accepts, then removes the placeholder. Null for every other invitation, and set
	 * to null when the placeholder is removed. Set by the claim route only, never by an invitation body.
	 */
	@MultiORMManyToOne(() => Employee, {
		nullable: true, // Indicates if the relation column value can be nullable or not.
		onDelete: 'SET NULL' // Defines the database cascade action on delete.
	})
	@JoinColumn()
	placeholderEmployee?: IEmployee;

	/**
	 * The identifier of the member without an account this invitation hands over.
	 */
	@ApiPropertyOptional({ type: () => String })
	@RelationId((invite: Invite) => invite.placeholderEmployee)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	placeholderEmployeeId?: ID;
	/*
	|--------------------------------------------------------------------------
	| @ManyToMany
	|--------------------------------------------------------------------------
	*/
	/**
	 * Organization Projects Invites
	 */
	@MultiORMManyToMany(() => OrganizationProject, {
		owner: true, // Indicates if the relation column value is the owner of the relation.
		pivotTable: 'invite_organization_project', // Defines the pivot table name.
		joinColumn: 'inviteId', // Defines the join column name.
		inverseJoinColumn: 'organizationProjectId' // Defines the inverse join column name.
	})
	@JoinTable({ name: 'invite_organization_project' })
	projects?: IOrganizationProject[];

	/**
	 * Organization Contacts Invites
	 */
	@MultiORMManyToMany(() => OrganizationContact, {
		owner: true, // Indicates if the relation column value is the owner of the relation.
		pivotTable: 'invite_organization_contact', // Defines the pivot table name.
		joinColumn: 'inviteId', // Defines the join column name.
		inverseJoinColumn: 'organizationContactId' // Defines the inverse join column name.
	})
	@JoinTable({ name: 'invite_organization_contact' })
	organizationContacts?: IOrganizationContact[];

	/**
	 * Organization Departments Invites
	 */
	@MultiORMManyToMany(() => OrganizationDepartment, {
		owner: true, // Indicates if the relation column value is the owner of the relation.
		pivotTable: 'invite_organization_department', // Defines the pivot table name.
		joinColumn: 'inviteId', // Defines the join column name.
		inverseJoinColumn: 'organizationDepartmentId' // Defines the inverse join column name.
	})
	@JoinTable({ name: 'invite_organization_department' })
	departments?: IOrganizationDepartment[];

	/**
	 * Organization Teams Invites
	 */
	@MultiORMManyToMany(() => OrganizationTeam, {
		owner: true, // Indicates if the relation column value is the owner of the relation.
		pivotTable: 'invite_organization_team', // Defines the pivot table name.
		joinColumn: 'inviteId', // Defines the join column name.
		inverseJoinColumn: 'organizationTeamId' // Defines the inverse join column name.
	})
	@JoinTable({ name: 'invite_organization_team' })
	teams?: IOrganizationTeam[];
}
