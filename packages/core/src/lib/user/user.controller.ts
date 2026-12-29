// Modified code from https://github.com/xmlking/ngx-starter-kit.
// MIT License, see https://github.com/xmlking/ngx-starter-kit/blob/develop/LICENSE
// Copyright (c) 2018 Sumanth Chinthagunta
import {
	Controller,
	Get,
	HttpStatus,
	Param,
	Query,
	UseGuards,
	HttpCode,
	Post,
	Body,
	Put,
	Delete,
	UsePipes,
	Inject,
	Optional
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { CommandBus } from '@nestjs/cqrs';
import { DeleteResult, FindOptionsWhere, UpdateResult } from 'typeorm';
import {
	ID,
	IPagination,
	IUser,
	IUserCreateInput,
	IUserSignInFactsSource,
	IUserUiPreferences,
	PermissionsEnum,
	USER_SIGN_IN_FACTS
} from '@gauzy/contracts';
import {
	BulkExecutor,
	BulkOperation,
	BulkResult,
	IBulkCreateRequest,
	applyAsSingleCreate,
	bulkCreateRequest,
	bulkOptionsOf,
	singleRouteBody
} from './../api';
import { Idempotent } from './../idempotency/idempotent.decorator';
import { CrudController, BaseQueryDTO } from './../core/crud';
import { RequestContext } from './../core/context';
import { TenantOrganizationBaseDTO } from './../core/dto';
import { AbstractValidationPipe, UUIDValidationPipe, ParseJsonPipe, UseValidationPipe } from './../shared/pipes';
import { PermissionGuard, TenantPermissionGuard } from './../shared/guards';
import { Permissions } from './../shared/decorators';
import { User } from './user.entity';
import { UserService } from './user.service';
import { UserCreateCommand, UserDeleteCommand } from './commands';
import { FactoryResetService } from './factory-reset/factory-reset.service';
import {
	UpdatePreferredLanguageDTO,
	UpdatePreferredComponentLayoutDTO,
	UpdateUserUiPreferencesDTO,
	CreateUserDTO,
	UpdateUserDTO,
	FindMeQueryDTO,
	UserSignInFactsQueryDTO
} from './dto';
import { asksForSignInFacts, attachSignInFacts, withoutSignInFactsFlag } from './user-sign-in-facts';

/** Allowlist of safe relations to prevent unauthorized data access */
const ALLOWED_RELATIONS: string[] = ['role', 'tenant', 'employee', 'candidate', 'tags'];

@ApiTags('User')
@ApiBearerAuth()
@Controller('/user')
export class UserController extends CrudController<User> {
	constructor(
		private readonly _userService: UserService,
		private readonly _factoryResetService: FactoryResetService,
		private readonly _commandBus: CommandBus,
		private readonly bulkExecutor: BulkExecutor,
		@Optional() @Inject(USER_SIGN_IN_FACTS) private readonly signInFacts?: IUserSignInFactsSource
	) {
		super(_userService);
	}

	/**
	 * GET endpoint to retrieve details of the currently logged-in user.
	 *
	 * @param options Query parameters specifying what additional relations to load for the user.
	 * @returns A Promise that resolves to the IUser object.
	 */
	@ApiOperation({ summary: 'Find current user.' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Found current user', type: User })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@Get('/me')
	@UseValidationPipe({ whitelist: true, transform: true })
	async findMe(@Query() options: FindMeQueryDTO): Promise<IUser> {
		return await this._userService.findMeUser(options);
	}

	/**
	 * GET user by email
	 *
	 * @param email
	 * @returns
	 */
	@ApiOperation({ summary: 'Find user by email address.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found user by email address',
		type: User
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_VIEW)
	@Get('/email/:email')
	async findByEmail(@Param('email') email: string): Promise<IUser | null> {
		// Scope the lookup to the CALLER'S tenant. ORG_USERS_VIEW authorizes reading the users of
		// your own tenant, not of every tenant on the installation — the unscoped lookup that used
		// to sit here answered for any address in the database and leaked a foreign tenant's user
		// profile (id, tenantId, names, phone, username, avatar, last login) to anyone who could
		// guess an email address.
		//
		// The contract is deliberately unchanged: a miss still resolves to `null` with a 200, which
		// is what the invite-contact form's async validator in the Angular UI checks for. Within the
		// tenant the endpoint behaves exactly as before.
		return await this._userService.getUserByEmailInTenant(email, RequestContext.currentTenantId());
	}

	/**
	 * UPDATE user preferred language
	 *
	 * @param entity
	 * @returns
	 */
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard)
	@Put('/preferred-language')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updatePreferredLanguage(@Body() entity: UpdatePreferredLanguageDTO): Promise<IUser | UpdateResult> {
		return await this._userService.updatePreferredLanguage(entity.preferredLanguage);
	}

	/**
	 * UPDATE user preferred component layout
	 *
	 * @param entity
	 * @returns
	 */
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard)
	@Put('/preferred-layout')
	@UseValidationPipe({ transform: true, whitelist: true })
	async updatePreferredComponentLayout(
		@Body() entity: UpdatePreferredComponentLayoutDTO
	): Promise<IUser | UpdateResult> {
		return await this._userService.updatePreferredComponentLayout(entity.preferredComponentLayout);
	}

	/**
	 * UPDATE the current user's per-feature UI preferences (shallow merge per feature key).
	 *
	 * Deliberately NOT `whitelist: true`: the body is keyed by feature (`aiChat`, ...) and future
	 * features add their own keys without a DTO change; unknown keys are validated structurally
	 * by the service (plain object or null, size-capped, no prototype keys).
	 *
	 * @param entity - Feature-keyed patch.
	 * @returns The merged preferences as stored.
	 */
	@ApiOperation({ summary: "Update the current user's UI preferences (per-feature shallow merge)." })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Merged UI preferences' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid patch' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard)
	@Put('/ui-preferences')
	@UseValidationPipe({ transform: true })
	async updateUiPreferences(@Body() entity: UpdateUserUiPreferencesDTO): Promise<IUserUiPreferences> {
		return await this._userService.updateUiPreferences(entity);
	}

	/**
	 * GET user count for specific tenant
	 *
	 * @returns
	 */
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_VIEW)
	@Get('/count')
	async getCount(@Query() options: FindOptionsWhere<User>): Promise<number> {
		return await this._userService.countBy(options);
	}

	/**
	 * GET users for specific tenant using pagination
	 *
	 * @param options
	 * @param query `includeSignInFacts=true` adds each user's sign-in facts; left out, the page is as before.
	 * @returns
	 */
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_VIEW)
	@Get('/pagination')
	async pagination(
		@Query() options: BaseQueryDTO<User>,
		@Query() query?: UserSignInFactsQueryDTO
	): Promise<IPagination<IUser>> {
		return await this.listUsers(options, query, (read) => this._userService.paginate(read));
	}

	/**
	 * GET users for specific tenant
	 *
	 * @param options
	 * @param query `includeSignInFacts=true` adds each user's sign-in facts; left out, the list is as before.
	 * @returns
	 */
	@ApiOperation({ summary: 'Find all users.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found users',
		type: User
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_VIEW)
	@Get('/')
	async findAll(
		@Query() options: BaseQueryDTO<User>,
		@Query() query?: UserSignInFactsQueryDTO
	): Promise<IPagination<IUser>> {
		return await this.listUsers(options, query, (read) => this._userService.findAll(read));
	}

	/**
	 * Reads a list of users with the options of the request, adding each user's sign-in facts when it asks for them.
	 * A request without the flag is read exactly as before: same options, nothing else read.
	 *
	 * @param options The list options of the request.
	 * @param query The request's query, read for the facts flag.
	 * @param read The list read of the route.
	 * @returns The list, with the facts when they were asked for and answered.
	 */
	private async listUsers(
		options: BaseQueryDTO<User>,
		query: UserSignInFactsQueryDTO | undefined,
		read: (options: BaseQueryDTO<User>) => Promise<IPagination<IUser>>
	): Promise<IPagination<IUser>> {
		if (!asksForSignInFacts(query)) {
			return await read(options);
		}
		const page = await read(withoutSignInFactsFlag(options));
		await attachSignInFacts(page.items, this.signInFacts);
		return page;
	}

	/**
	 * GET user by id
	 *
	 * @param id
	 * @param data
	 * @returns
	 */
	@ApiOperation({ summary: 'Find User by id.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found one record',
		type: User
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_VIEW)
	@Get('/:id')
	async findById(@Param('id', UUIDValidationPipe) id: ID, @Query('data', ParseJsonPipe) data?: any): Promise<IUser> {
		const rawRelations = data?.relations;

		let relations: any;
		if (Array.isArray(rawRelations)) {
			// Filter array entries to only allowed relation names
			relations = rawRelations.filter((r: unknown) => typeof r === 'string' && ALLOWED_RELATIONS.includes(r));
		} else if (typeof rawRelations === 'object' && rawRelations !== null) {
			// Keep only allowed top-level keys and coerce values to true (strip nested objects)
			relations = Object.fromEntries(
				Object.entries(rawRelations)
					.filter(([key, val]) => ALLOWED_RELATIONS.includes(key) && typeof val !== 'object')
					.map(([key]) => [key, true])
			);
		} else {
			relations = {};
		}

		return await this._userService.findOneByIdString(id, { relations });
	}

	/**
	 * CREATE user for specific tenant
	 *
	 * @param entity
	 * @returns
	 */
	@ApiOperation({ summary: 'Create new record' })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'The record has been successfully created.' /*, type: T*/
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input, The response body may contain clues as to what went wrong'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_EDIT)
	@HttpCode(HttpStatus.CREATED)
	@Post('/')
	@UseValidationPipe({ whitelist: true })
	async create(@Body() entity: CreateUserDTO): Promise<IUser> {
		return await this._commandBus.execute(new UserCreateCommand(entity));
	}

	/**
	 * CREATE users in bulk
	 *
	 * One request creates many users of the caller's tenant and answers one outcome per item. The batch is
	 * the platform's — `@BulkOperation` declares what this route accepts, the executor is configured from
	 * that declaration, authorises the whole request once and refuses a batch it cannot read before writing
	 * anything.
	 *
	 * **Each item is `POST /user`**: its body runs through that route's own validation pipe — whose
	 * whitelist keeps every credential member out of the write, as it does for a single user — and then
	 * through that route's handler, which dispatches `UserCreateCommand`. That command is where a user's
	 * role is decided: it ignores a stated id, pins the role the payload names to one id, resolves it in the
	 * caller's tenant and refuses `SUPER_ADMIN` to a caller who does not hold `SUPER_ADMIN_EDIT`. A batch
	 * runs that decision for every item, so it can assign no role the caller could not assign one user at
	 * a time, and an item asking for one is refused with the command's own reason while the others apply.
	 *
	 * The outcome names the user each item created by its id and nothing else: no member of the row — no
	 * credential, no hash — is ever part of a batch's answer.
	 *
	 * A batch creates what it can and reports the rest; **`atomic: true` is refused before item 0**
	 * (`BULK_ATOMIC_UNSUPPORTED`, declared `atomic: false`): each item runs the single create, which writes
	 * through its own repositories, so the batch cannot be rolled back as one. The route declares no dry run
	 * and no write mode either (see `bulkCreateRequest`).
	 *
	 * @param request The batch: the items, each the body `POST /user` takes.
	 * @returns What applied, what did not, and the counts derived from both.
	 */
	@ApiOperation({ summary: 'Create users in bulk' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The batch was applied, with one outcome per item' })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'The request or an item could not be read, or it asked for "atomic" (BULK_ATOMIC_UNSUPPORTED)'
	})
	@ApiResponse({ status: HttpStatus.PAYLOAD_TOO_LARGE, description: 'BULK_LIMIT_EXCEEDED' })
	@ApiResponse({ status: HttpStatus.UNPROCESSABLE_ENTITY, description: 'BULK_ALL_ITEMS_FAILED' })
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_EDIT)
	@Idempotent({ scope: 'user.bulk', required: false, resourceType: 'user' })
	@BulkOperation({
		resource: 'user',
		// Below the platform's 200: a user create is the batch with the most at stake — every item resolves its
		// role in the database and runs the role-grant check before it writes — so a batch is kept to a size an
		// operator can review item by item.
		maxItems: 50,
		permission: PermissionsEnum.ORG_USERS_EDIT,
		// Each item is the single create, which writes through its own repositories: no batch transaction.
		atomic: false
	})
	@Post('/bulk')
	async bulk(@Body() request: IBulkCreateRequest<IUserCreateInput>): Promise<BulkResult<IUserCreateInput>> {
		const batch = bulkCreateRequest(request);

		return await this.bulkExecutor.execute<IUserCreateInput>(
			batch,
			(item, context) => applyAsSingleCreate(item, context, (body) => this.createAsSingleRoute(body)),
			bulkOptionsOf(UserController, 'bulk')
		);
	}

	/**
	 * Creates one item of a batch exactly as `POST /user` creates its body: through the route's own pipes,
	 * then through the route's handler.
	 *
	 * @param body The item, as the single route's body.
	 * @returns The user created.
	 */
	private async createAsSingleRoute(body: IUserCreateInput): Promise<IUser> {
		return await this.create(await singleRouteBody<CreateUserDTO>(UserController, 'create')(body));
	}

	/**
	 * UPDATE user by id
	 *
	 * @param id
	 * @param entity
	 * @returns
	 */
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_EDIT, PermissionsEnum.PROFILE_EDIT)
	@Put('/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: ID, @Body() entity: UpdateUserDTO): Promise<IUser> {
		const { currentPassword, currentEmailCode, ...profile } = entity;
		return await this._userService.updateProfile(id, { ...profile, id }, currentPassword, currentEmailCode);
	}

	/**
	 * DELETE all user data from all tables
	 *
	 * Declared before `DELETE /:id`: routes match in declaration order, and `/:id` (with its UUID pipe)
	 * used to catch `DELETE /user/reset` and answer 400, so "Delete all data" never ran.
	 *
	 * @returns
	 */
	@ApiOperation({ summary: 'Delete all user data.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Deleted all user data.',
		type: User
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ACCESS_DELETE_ALL_DATA)
	@Delete('/reset')
	async factoryReset() {
		return await this._factoryResetService.reset();
	}

	/**
	 * To permanently delete your account from your Gauzy app:
	 *
	 * @param id
	 * @returns
	 */
	@ApiOperation({
		summary: 'Delete record'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The record has been successfully deleted'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ACCESS_DELETE_ACCOUNT)
	@Delete('/:id')
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<DeleteResult> {
		return await this._commandBus.execute(new UserDeleteCommand(id));
	}

	/**
	 * SOFT DELETE user by id
	 *
	 * Overrides the inherited `CrudController.softRemove()` route only to attach the permission gate.
	 * Left bare, any tenant member could soft-delete any user of the tenant, the admin included
	 * (GHSA-v79w-54p2-wmh5). ORG_USERS_EDIT, not the `delete` pair: EMPLOYEE holds ACCESS_DELETE_ACCOUNT
	 * for self-deletion, which `UserService.delete` enforces and the soft route would not.
	 *
	 * @param id
	 * @returns
	 */
	@ApiOperation({ summary: 'Soft delete a record by ID' })
	@ApiResponse({
		status: HttpStatus.ACCEPTED,
		description: 'Record soft deleted successfully'
	})
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_EDIT)
	@Delete(':id/soft')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<User> {
		return super.softRemove(id, ...options);
	}

	/**
	 * RESTORE a soft-deleted user by id
	 *
	 * Overrides the inherited `CrudController.softRecover()` route only to attach the permission gate.
	 * Left bare, any tenant member could soft-delete any user of the tenant, the admin included
	 * (GHSA-v79w-54p2-wmh5). ORG_USERS_EDIT, not the `delete` pair: EMPLOYEE holds ACCESS_DELETE_ACCOUNT
	 * for self-deletion, which `UserService.delete` enforces and the soft route would not.
	 *
	 * @param id
	 * @returns
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted record by ID' })
	@ApiResponse({
		status: HttpStatus.ACCEPTED,
		description: 'Record restored successfully'
	})
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.ORG_USERS_EDIT)
	@Put(':id/recover')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<User> {
		return super.softRecover(id, ...options);
	}
}
