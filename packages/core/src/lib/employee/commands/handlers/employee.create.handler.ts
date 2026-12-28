import { CommandBus, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
	ComponentLayoutStyleEnum,
	EmployeeKindEnum,
	ID,
	IEmployee,
	IUser,
	LanguagesEnum,
	RolesEnum
} from '@gauzy/contracts';
import { environment } from '@gauzy/config';
import { isEmpty } from '@gauzy/utils';
import { RequestContext } from './../../../core/context';
import { AuthService } from '../../../auth/auth.service';
import { UserOrganizationService } from '../../../user-organization/user-organization.services';
import { EmployeeService } from '../../employee.service';
import { assertNoAgentRestrictionOnCreate } from '../../agent-exit-logout-restriction';
import { EmployeeCreateCommand } from '../employee.create.command';
import { EmailService } from './../../../email-send/email.service';
import { UserCreateCommand } from './../../../user/commands';
import { RoleService } from './../../../role/role.service';
import { UserService } from './../../../user/user.service';

/**
 * The input without the fields of a member without an account (ever-co/ever-gauzy#11913), which only the placeholder
 * routes set: `POST /employee` and `POST /employee/bulk` pass their body on unchecked.
 */
function withoutPlaceholderFields<T extends object>(input: T): T {
	const copy = { ...input } as T & { isPlaceholder?: unknown; placeholderEmail?: unknown };
	delete copy.isPlaceholder;
	delete copy.placeholderEmail;
	return copy;
}

@CommandHandler(EmployeeCreateCommand)
export class EmployeeCreateHandler implements ICommandHandler<EmployeeCreateCommand> {
	constructor(
		private readonly _commandBus: CommandBus,
		private readonly _employeeService: EmployeeService,
		private readonly _userOrganizationService: UserOrganizationService,
		private readonly _authService: AuthService,
		private readonly _emailService: EmailService,
		private readonly _roleService: RoleService,
		private readonly _userService: UserService
	) {}

	/**
	 * Execute the employee creation command.
	 *
	 * @param command - The employee creation command.
	 * @returns The created employee.
	 * @throws SomeAppropriateException if an error occurs during the process.
	 */
	public async execute(command: EmployeeCreateCommand): Promise<IEmployee> {
		const { originUrl = environment.clientBaseUrl } = command;
		// Only the placeholder routes make a member without an account (#11913): a body never sets its fields.
		const input = withoutPlaceholderFields(command.input);
		const languageCode = command.languageCode || LanguagesEnum.ENGLISH;
		// Issue #9873: exit/logout can only be restricted on an existing employee, with an acknowledgement.
		assertNoAgentRestrictionOnCreate(input);
		await this.assertNamesNoStoredEmployee((input as { id?: ID }).id);
		const { organizationId } = input;

		if (isEmpty(input.userId)) {
			const tenantId = RequestContext.currentTenantId();
			let existingUser: IUser | null = null;

			if (!input.user?.email) {
				throw new BadRequestException('User email is required when userId is not provided');
			}

			try {
				// Check if a user with this email already exists in the current tenant
				// Include role relation for addUserToOrganization which checks user.role.name
				existingUser = await this._userService.findOneByOptions({
					where: { email: input.user.email, tenantId },
					relations: { role: true }
				});
			} catch (error) {
				if (!(error instanceof NotFoundException)) {
					throw error;
				}
				// User not found - existingUser remains null and we'll create a new user
			}

			if (existingUser) {
				// The account behind an agent, or behind a member without an account, is not filed as a person (409).
				await this._employeeService.assertNotAgentAccount(existingUser.id, tenantId);
				await this._employeeService.assertNotPlaceholderAccount(existingUser.id, tenantId);

				// Check if an employee already exists for this user in this organization
				try {
					const existingEmployee = await this._employeeService.findOneByWhereOptions({
						userId: existingUser.id,
						organizationId
					});
					if (existingEmployee) {
						throw new BadRequestException('Employee already exists for this user in this organization');
					}
				} catch (error) {
					if (!(error instanceof NotFoundException)) {
						throw error;
					}
					// No existing employee found - proceed with creation
				}

				// Determine if user has administrative privileges
				const isUserAdmin = [RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN].includes(
					existingUser.role?.name as RolesEnum
				);

				// User already exists in this tenant - create only the employee
				const employee = await this._employeeService.create({
					...input,
					// The employee routes file people; an agent is provisioned only by createAgentEmployee.
					kind: EmployeeKindEnum.HUMAN,
					user: existingUser,
					organizationId,
					organization: { id: organizationId },
					allowManualTime: isUserAdmin,
					allowModifyTime: isUserAdmin,
					allowDeleteTime: isUserAdmin
				});

				// Assign organization to the existing user
				if (!!employee.organizationId) {
					await this._userOrganizationService.addUserToOrganization(existingUser, organizationId);
				}

				return employee;
			}

			// User doesn't exist in this tenant - create new user and employee
			// 1. Find employee role for relative tenant
			const role = await this._roleService.findOneByWhereOptions({
				name: RolesEnum.EMPLOYEE,
				tenantId: RequestContext.currentTenantId()
			});

			// 2. Get Password Hash
			const passwordHash = await this._authService.getPasswordHash(input.password);

			// 3. Create user to relative tenant.
			const user = await this._commandBus.execute(
				new UserCreateCommand({
					...input.user,
					// The role is decided here, server-side. Pin BOTH role fields to it: the spread above can
					// carry a body `user.roleId` (or a string `user.role`), which would otherwise sit next to the
					// trusted role and could be what gets persisted (GHSA-x4mv-fhwj-g3rp).
					role,
					roleId: role?.id,
					hash: passwordHash,
					preferredLanguage: languageCode,
					preferredComponentLayout: ComponentLayoutStyleEnum.TABLE
				})
			);

			// 4. Create employee for specific user
			const employee = await this._employeeService.create({
				...input,
				kind: EmployeeKindEnum.HUMAN,
				user,
				organizationId,
				organization: { id: organizationId }
			});

			// 5. Assign organizations to the employee user
			if (!!employee.organizationId) {
				await this._userOrganizationService.addUserToOrganization(user, organizationId);
			}

			// 6. Send welcome email to user register employee
			this._emailService.welcomeUser(user, languageCode, organizationId, originUrl);
			return employee;
		} else {
			// The account behind an agent, or behind a member without an account, is not filed as a person (409).
			// Checked before the `try` below, which logs and swallows what fails.
			await this._employeeService.assertNotAgentAccount(input.userId, RequestContext.currentTenantId());
			await this._employeeService.assertNotPlaceholderAccount(input.userId, RequestContext.currentTenantId());

			try {
				const user = await this._userService.findOneByIdString(input.userId, {
					relations: { role: true }
				});

				// Determine if user has administrative privileges
				const isUserAdmin = [RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN].includes(user.role?.name as RolesEnum);

				//1. Create employee for specific user
				return await this._employeeService.create({
					...input,
					kind: EmployeeKindEnum.HUMAN,
					user,
					organizationId,
					organization: { id: organizationId },
					allowManualTime: isUserAdmin,
					allowModifyTime: isUserAdmin,
					allowDeleteTime: isUserAdmin
				});
			} catch (error) {
				console.log('Error while creating employee for existing user', error);
			}
		}
	}

	/**
	 * Refuses a create that names a stored employee, a removed one included: saving it would write that employee
	 * without the rules of the update (`EmployeeUpdateHandler`). An id no employee has is kept for the new one.
	 *
	 * @param id The id the body states, if any.
	 * @throws BadRequestException When an employee has this id.
	 */
	private async assertNamesNoStoredEmployee(id?: ID): Promise<void> {
		if (!id) {
			return;
		}
		try {
			await this._employeeService.findOneByIdString(id, { withDeleted: true });
		} catch (error) {
			if (error instanceof NotFoundException) {
				return;
			}
			throw error;
		}
		throw new BadRequestException('An employee with this id already exists. Update it instead.');
	}
}
