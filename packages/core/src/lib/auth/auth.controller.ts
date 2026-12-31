import {
	BadRequestException,
	Body,
	Controller,
	Get,
	Headers,
	HttpCode,
	HttpStatus,
	Post,
	Query,
	UseGuards
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiBadRequestResponse, ApiBody, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { I18nLang } from 'nestjs-i18n';
import { Public } from '@gauzy/common';
import {
	IAuthResponse,
	IRegistrationConfig,
	ISocialAccount,
	ISocialAccountExistUser,
	ITokenPair,
	IUserSigninWorkspaceResponse,
	LanguagesEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { parseToBoolean } from '@gauzy/utils';
import { RequestContext } from '../core/context';
import { UseValidationPipe } from '../shared/pipes';
import { User as IUser } from '../user/user.entity';
import { ChangePasswordRequestDTO, ResetPasswordRequestDTO } from './../password-reset/dto';
import { Permissions, TargetTenantInBody } from './../shared/decorators';
import {
	AuthRefreshGuard,
	PermissionGuard,
	RegisterAuthorizationGuard,
	SubscriptionRequiredGuard,
	TenantPermissionGuard
} from './../shared/guards';
import { RegisterUserDTO, UserLoginDTO, UserSigninWorkspaceDTO } from './../user/dto';
import { AuthService } from './auth.service';
import { RegistrationPolicyService, SelfRegistrationGuard } from './auth-switches';
import { IWorkspaceOpening } from './open-workspace';
import {
	AuthLoginCommand,
	AuthRegisterCommand,
	WorkspaceSigninSendCodeCommand,
	WorkspaceSigninVerifyTokenCommand
} from './commands';
import {
	HasPermissionsQueryDTO,
	HasRoleQueryDTO,
	RefreshTokenDto,
	SigninCodeRequestDTO,
	SwitchOrganizationDTO,
	SwitchWorkspaceDTO,
	WorkspaceSigninDTO,
	WorkspaceSigninEmailVerifyDTO
} from './dto';
import { FindUserBySocialLoginDTO, SocialLoginBodyRequestDTO } from './social-account/dto';

@ApiTags('Auth')
@Controller('/auth')
export class AuthController {
	constructor(
		private readonly authService: AuthService,
		private readonly commandBus: CommandBus,
		private readonly registrationPolicyService: RegistrationPolicyService
	) {}

	/**
	 * Check if the user is authenticated.
	 *
	 * @returns
	 */
	@ApiOperation({ summary: 'Check if user is authenticated' })
	@ApiOkResponse({ description: 'The success server response' })
	@ApiBadRequestResponse({ description: 'Bad request response' })
	@Get('/authenticated')
	@Public()
	async authenticated(): Promise<boolean> {
		const token = RequestContext.currentToken();
		return await this.authService.isAuthenticated(token);
	}

	/**
	 * Check if the user has a specific role.
	 *
	 * @param query - Query parameters containing roles.
	 * @returns
	 */
	@ApiOperation({ summary: 'Check if the user has a specific role' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST })
	@Get('/role')
	@UseValidationPipe()
	async hasRole(@Query() query: HasRoleQueryDTO): Promise<boolean> {
		return await this.authService.hasRole(query.roles);
	}

	/**
	 * Check if the user has specific permissions.
	 *
	 * @param query - Query parameters containing permissions.
	 * @returns
	 */
	@ApiOperation({ summary: 'Check if the user has specific permissions' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST })
	@Get('/permissions')
	@UseValidationPipe()
	async hasPermissions(@Query() query: HasPermissionsQueryDTO): Promise<boolean> {
		return await this.authService.hasPermissions(query.permissions);
	}

	/**
	 * Register a new user.
	 *
	 * @param input - User registration data.
	 * @param languageCode - Language code.
	 * @param origin - Origin
	 * @returns
	 */
	@ApiOperation({ summary: 'Register a new user' })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'The record has been successfully created.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input, the response body may contain clues as to what went wrong'
	})
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description:
			'Registration is disabled on this server (APP_USER_REGISTRATION or ALLOW_TENANTS_REGISTRATION is false)'
	})
	@Post('/register')
	@Public()
	// Order matters: RegisterAuthorizationGuard authenticates an admin creating a user and sets
	// request.user, which SelfRegistrationGuard and SubscriptionRequiredGuard then read to let that case
	// through. SelfRegistrationGuard refuses a public sign-up while the operator has closed registration
	// (inert with the default switches), before SubscriptionRequiredGuard could ask Stripe about the address.
	// SubscriptionRequiredGuard is inert unless STRIPE_SECRET_KEY is set.
	@UseGuards(RegisterAuthorizationGuard, SelfRegistrationGuard, SubscriptionRequiredGuard)
	@UseValidationPipe({ whitelist: true, transform: true })
	@Throttle({ default: { limit: 3, ttl: 60000 } })
	async register(
		@Body() input: RegisterUserDTO,
		@I18nLang() languageCode: LanguagesEnum,
		@Headers('origin') origin: string
	): Promise<IUser> {
		return await this.commandBus.execute(
			new AuthRegisterCommand(
				{
					originalUrl: origin,
					...input
				},
				languageCode
			)
		);
	}

	/**
	 * Whether this server accepts new accounts through its public sign-up.
	 *
	 * Public: the sign-in and register pages ask it before anyone is signed in, to hide the Register links on a
	 * server whose operator closed registration. It reveals nothing the register route does not.
	 *
	 * @returns `{ enabled }`, false while `APP_USER_REGISTRATION` or `ALLOW_TENANTS_REGISTRATION` closes it.
	 */
	@ApiOperation({ summary: 'Whether this server accepts new accounts through its public sign-up' })
	@ApiOkResponse({ description: 'The registration availability of this server' })
	@Get('/registration/config')
	@Public()
	async registrationConfig(): Promise<IRegistrationConfig> {
		return { enabled: await this.registrationPolicyService.isSelfRegistrationOpen() };
	}

	/**
	 * User login.
	 *
	 * @param input - User login data.
	 * @returns
	 */
	@HttpCode(HttpStatus.OK)
	@Post('/login')
	@Public()
	@UseValidationPipe({ transform: true })
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async login(@Body() input: UserLoginDTO): Promise<IAuthResponse | null> {
		return await this.commandBus.execute(new AuthLoginCommand(input));
	}
	/**
	 * Sign in workspaces by email and password.
	 *
	 * @param input - User sign-in data.
	 * @returns
	 */
	@HttpCode(HttpStatus.OK)
	@Post('/signin.email.password')
	@Public()
	@UseValidationPipe()
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async signinWorkspacesByPassword(@Body() input: UserSigninWorkspaceDTO): Promise<IUserSigninWorkspaceResponse> {
		return await this.authService.signinWorkspacesByEmailPassword(input, parseToBoolean(input.includeTeams));
	}

	/**
	 * Check if any user with the given provider infos exists

	 * @param input An object that contains the provider name and the provider Account ID
	 * @returns A promise that resolves to a boolean specifying if the user exists or not
	 */

	@HttpCode(HttpStatus.OK)
	@Post('/signup.provider.social')
	@Public()
	@UseValidationPipe()
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async socialSignupCheckIfUserExistsBySocial(
		@Body() input: FindUserBySocialLoginDTO
	): Promise<ISocialAccountExistUser> {
		return await this.authService.socialSignupCheckIfUserExistsBySocial(input);
	}

	/**
	 * Sign in workspaces by email social media.
	 *
	 * @param input - User sign-in data.
	 * @returns
	 */
	@HttpCode(HttpStatus.OK)
	@Post('/signin.email.social')
	@Public()
	@UseValidationPipe()
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async signinWorkspacesBySocial(@Body() input: SocialLoginBodyRequestDTO): Promise<IUserSigninWorkspaceResponse> {
		return await this.authService.signinWorkspacesByEmailSocial(input, parseToBoolean(input.includeTeams));
	}

	@HttpCode(HttpStatus.OK)
	@Post('/signup.link.account')
	@Public()
	@UseValidationPipe()
	@Throttle({ default: { limit: 3, ttl: 60000 } })
	async linkUserToSocialAccount(@Body() input: SocialLoginBodyRequestDTO): Promise<ISocialAccount> {
		return await this.authService.linkUserToSocialAccount(input);
	}

	/**
	 * Send a workspace sign-in code by email.
	 *
	 * @param entity - User email data, and whether the email carries the code without the sign-in link.
	 * @param locale - Language code.
	 * @returns
	 */
	@HttpCode(HttpStatus.OK)
	@Post('/signin.email')
	@Public()
	@UseValidationPipe({ transform: true })
	@Throttle({ default: { limit: 3, ttl: 60000 } })
	async sendWorkspaceSigninCode(
		@Body() entity: SigninCodeRequestDTO,
		@I18nLang() locale: LanguagesEnum
	): Promise<any> {
		return await this.commandBus.execute(new WorkspaceSigninSendCodeCommand(entity, locale));
	}

	/**
	 * Confirm workspace sign-in by email code.
	 *
	 * @param input - Workspace sign-in email verification data.
	 * @returns
	 */
	@Post('/signin.email/confirm')
	@Public()
	@UseValidationPipe({ whitelist: true })
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async signinWorkspacesByMagicCode(
		@Body() input: WorkspaceSigninEmailVerifyDTO
	): Promise<IUserSigninWorkspaceResponse> {
		return await this.authService.signinWorkspacesByMagicCode(input, parseToBoolean(input.includeTeams));
	}

	/**
	 * Sign in to a workspace by token.
	 *
	 * @param input - Workspace sign-in data.
	 * @returns
	 */
	@Post('/signin.workspace')
	@Public()
	@UseValidationPipe({ whitelist: true })
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async signinWorkspaceByToken(@Body() input: WorkspaceSigninDTO): Promise<IAuthResponse | null> {
		return await this.commandBus.execute(new WorkspaceSigninVerifyTokenCommand(input));
	}

	/**
	 * Reset the user's password.
	 *
	 * @param request - Password change request data.
	 * @returns
	 */
	@Post('/reset-password')
	@Public()
	@UseValidationPipe({ whitelist: true })
	@Throttle({ default: { limit: 3, ttl: 60000 } })
	async resetPassword(@Body() request: ChangePasswordRequestDTO) {
		return await this.authService.resetPassword(request);
	}

	/**
	 * Request a password reset.
	 *
	 * @param body - Password reset request data.
	 * @param origin - Origin Request Header.
	 * @param languageCode - Language code.
	 * @returns
	 */
	@Post('/request-password')
	@Public()
	@UseValidationPipe({ whitelist: true })
	@Throttle({ default: { limit: 3, ttl: 60000 } })
	async requestPassword(
		@Body() body: ResetPasswordRequestDTO,
		@Headers('origin') origin: string,
		@I18nLang() languageCode: LanguagesEnum
	): Promise<boolean | BadRequestException> {
		return await this.authService.requestResetPassword(body, languageCode, origin);
	}

	/**
	 * Logout the user by revoking the provided refresh token and the current access token. If no refresh token is provided, it will attempt to revoke the current access token only. Any errors during the revocation process are logged but do not prevent the logout from completing.
	 *
	 * @param refreshToken The refresh token to be revoked. This is optional as the function will attempt to revoke the current access token regardless.
	 * @returns void
	 */
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		summary: 'Logout user',
		description:
			'Revokes the provided refresh token. If no token is supplied, ' +
			'the token from the current request context is used. ' +
			'Individual revocation failures are logged but do not cause the request to fail.'
	})
	@ApiBody({
		description: 'Optional token pair to revoke.',
		required: false,
		schema: {
			type: 'object',
			properties: {
				refresh_token: {
					type: 'string',
					description: 'Refresh token to revoke.'
				}
			}
		}
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully logged out. The provided token has been revoked.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Request body is malformed or contains unrecognized fields.'
	})
	@Post('/logout')
	@UseValidationPipe({ whitelist: true })
	async logout(@Body('refresh_token') refreshToken?: string): Promise<void> {
		await this.authService.logout(refreshToken);
	}

	/**
	 * Refresh the access token using a refresh token.
	 *
	 * @param input - Refresh token data.
	 * @returns
	 */
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ summary: 'Refresh token' })
	@Public()
	@UseGuards(AuthRefreshGuard)
	@Post('/refresh-token')
	@UseValidationPipe()
	async refreshToken(@Body() input: RefreshTokenDto): Promise<ITokenPair | null> {
		return await this.authService.rotateTokens(input.refresh_token, input);
	}

	/**
	 * Get all workspaces (tenants) that the current authenticated user has access to.
	 *
	 * @param includeTeams - Whether to include teams in the response (default: false).
	 * @returns A promise that resolves to the user signin workspace response.
	 */
	@ApiOperation({
		summary: 'Get user workspaces',
		description:
			'Retrieve all workspaces (tenants) that the authenticated user has access to. Optionally include team information for each workspace.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved user workspaces.'
	})
	@ApiResponse({
		status: HttpStatus.UNAUTHORIZED,
		description: 'User not authenticated or no workspaces found.'
	})
	@HttpCode(HttpStatus.OK)
	@Get('/workspaces')
	@UseGuards(TenantPermissionGuard)
	async getUserWorkspaces(@Query('includeTeams') includeTeams?: string): Promise<IUserSigninWorkspaceResponse> {
		return await this.authService.getUserWorkspaces(parseToBoolean(includeTeams));
	}

	/**
	 * Open another workspace for the signed-in person (ever-co/ever-teams#5025), without signing them out.
	 *
	 * Answers the account the workspace is created with, as a workspace sign-in token for `POST /auth/signin.workspace`.
	 * The new workspace counts as a new tenant: refused when the operator has closed tenant registration.
	 */
	@ApiOperation({
		summary: 'Open another workspace',
		description:
			'Answers a workspace sign-in for a new account of the signed-in person, with no tenant yet: exchanged at /auth/signin.workspace, it creates the workspace (tenant, organization, team) through the sign-up routes. The caller must have confirmed their e-mail address.'
	})
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'The e-mail address and the workspace sign-in token of the new account.'
	})
	@ApiResponse({
		status: HttpStatus.FORBIDDEN,
		description:
			'Tenant registration is closed, the e-mail address is not confirmed, or the token is not first-party.'
	})
	@Post('/workspaces')
	@UseGuards(TenantPermissionGuard)
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	async openWorkspace(): Promise<IWorkspaceOpening> {
		await this.registrationPolicyService.assertTenantRegistrationOpen();
		return await this.authService.openWorkspace();
	}

	/**
	 * Switch the current user to a different workspace (tenant).
	 *
	 * @param input - Switch workspace data containing tenant ID.
	 * @returns A promise that resolves to the authentication response with new tokens or null if switching fails.
	 */
	@ApiOperation({
		summary: 'Switch user workspace',
		description:
			'Switch the authenticated user to a different workspace (tenant). Returns new authentication tokens for the target workspace.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully switched workspace. Returns new authentication tokens.'
	})
	@ApiResponse({
		status: HttpStatus.UNAUTHORIZED,
		description: 'User not authenticated or does not have access to the workspace.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid workspace switch request. Check that tenantId is a valid UUID.'
	})
	@HttpCode(HttpStatus.OK)
	@Post('/switch-workspace')
	@TargetTenantInBody()
	@UseGuards(TenantPermissionGuard)
	@UseValidationPipe({ whitelist: true })
	async switchWorkspace(@Body() input: SwitchWorkspaceDTO): Promise<IAuthResponse | null> {
		return await this.authService.switchWorkspace(input.tenantId);
	}

	/**
	 * Switch to a different organization within the current workspace
	 */
	@ApiOperation({ summary: 'Switch to a different organization within the current workspace' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully switched organization. Returns new authentication tokens.'
	})
	@ApiResponse({
		status: HttpStatus.UNAUTHORIZED,
		description: 'User not authenticated or does not have access to the organization.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid organization switch request. Check that organizationId is a valid UUID.'
	})
	@HttpCode(HttpStatus.OK)
	@Post('/switch-organization')
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.CHANGE_SELECTED_ORGANIZATION)
	@UseValidationPipe({ whitelist: true })
	async switchOrganization(@Body() input: SwitchOrganizationDTO): Promise<IAuthResponse | null> {
		return await this.authService.switchOrganization(input.organizationId);
	}
}
