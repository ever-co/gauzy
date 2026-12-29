import { CommandBus, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { BadRequestException } from '@nestjs/common';
import {
	CandidateStatusEnum,
	ComponentLayoutStyleEnum,
	ICandidate,
	ID,
	LanguagesEnum,
	RolesEnum
} from '@gauzy/contracts';
import { environment } from '@gauzy/config';
import { assertNamesNoStoredRow } from './../../../core/crud/stored-row.helper';
import { UserCreateCommand } from './../../../user/commands';
import { CandidateCreateCommand } from '../candidate.create.command';
import { AuthService } from './../../../auth/auth.service';
import { CandidateService } from '../../candidate.service';
import { RoleService } from './../../../role/role.service';
import { UserOrganizationService } from './../../../user-organization/user-organization.services';
import { EmailService } from './../../../email-send/email.service';

@CommandHandler(CandidateCreateCommand)
export class CandidateCreateHandler implements ICommandHandler<CandidateCreateCommand> {
	constructor(
		private readonly _commandBus: CommandBus,
		private readonly _authService: AuthService,
		private readonly _candidateService: CandidateService,
		private readonly _roleService: RoleService,
		private readonly _userOrganizationService: UserOrganizationService,
		private readonly _emailService: EmailService
	) {}

	/**
	 * Executes the candidate creation process.
	 *
	 * @param command - The command containing the necessary information to create a candidate.
	 * @returns A promise that resolves to the created candidate.
	 * @throws BadRequestException if any error occurs during the candidate creation process.
	 */
	public async execute(command: CandidateCreateCommand): Promise<ICandidate> {
		try {
			const { input, originUrl = environment.clientBaseUrl, languageCode } = command;

			// Before the user is created, so a refused candidate leaves no account behind.
			await assertNamesNoStoredRow(
				this._candidateService,
				(input as { id?: ID }).id,
				'A candidate with this id already exists. Update it instead.'
			);

			// Find candidate role for the relative tenant
			const role = await this._roleService.findOneByWhereOptions({
				name: RolesEnum.CANDIDATE
			});

			// 1. Create user to relative candidate for specific tenant.
			const user = await this._commandBus.execute(
				new UserCreateCommand({
					...input.user,
					// The role is decided here, server-side. Pin BOTH role fields to it: the spread above can
					// carry a body `user.roleId` (or a string `user.role`), which would otherwise sit next to the
					// trusted role and could be what gets persisted (GHSA-x4mv-fhwj-g3rp).
					role,
					roleId: role?.id,
					hash: await this._authService.getPasswordHash(input.password),
					preferredLanguage: languageCode || LanguagesEnum.ENGLISH,
					preferredComponentLayout: ComponentLayoutStyleEnum.TABLE
				})
			);

			// 2. Create candidate for specific user.
			//
			// `Candidate.user` cascades, and the nested-graph check reduces an EXISTING user to `{ id }`
			// so a cascade can never write into an account (GHSA-jh6m-9fxr-rx3c). The user was just
			// created here, so the link is all this needs — but the response must still carry the user
			// the caller asked for (the UI reads `candidate.user.firstName`), hence the re-attach below.
			const candidate = await this._candidateService.create({
				...input,
				status: CandidateStatusEnum.APPLIED,
				user
			});
			candidate.user = user;

			// 3. Assign organization to the candidate user
			if (candidate.organizationId) {
				await this._userOrganizationService.addUserToOrganization(user, candidate.organizationId);
			}

			// 4. Send welcome email to candidate user
			this._emailService.welcomeUser(user, languageCode, candidate.organizationId, originUrl);
			return candidate;
		} catch (error) {
			throw new BadRequestException(error);
		}
	}
}
