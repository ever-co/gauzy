/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { ExecutionContext, Logger, Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { ID, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { PermissionGuard } from '../shared/guards/permission.guard';
import { RoleGuard } from '../shared/guards/role.guard';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { CandidateFeedbacksController } from './candidate-feedbacks.controller';
import { CandidateFeedbacksResolver } from './candidate-feedbacks.resolver';
import { CandidatePersonalQualitiesController } from '../candidate-personal-qualities/candidate-personal-qualities.controller';
import { CandidateTechnologiesController } from '../candidate-technologies/candidate-technologies.controller';
import { CandidateInterviewVocabularyResolver } from '../candidate-interview/candidate-interview-vocabulary.resolver';

/**
 * The panel's verdicts on a candidate are read with ORG_CANDIDATES_VIEW, as the candidates are: the list, the page,
 * the count, one verdict and an interview's verdicts, on REST and on GraphQL. By default only SUPER_ADMIN and ADMIN
 * hold it. These run the real `PermissionGuard` over the real route and field metadata, for a caller holding exactly
 * the default permissions of each role.
 *
 * The technologies and personal qualities rated in those verdicts are read by the three roles their other routes
 * name (CANDIDATE, SUPER_ADMIN, ADMIN): the count, the page and the node, inherited from the CRUD base without a
 * guard, now state them, and the real `RoleGuard` is run over them.
 */
const TENANT_ID = '2a4c6e80-0000-4000-8000-000000000001';
const ROLE_ID = '2a4c6e80-0000-4000-8000-0000000000aa';

type Surface = { target: Type<unknown>; handler: string };

const at =
	(target: Type<unknown>) =>
	(handler: string): Surface => ({ target, handler });
const FEEDBACK_REST = at(CandidateFeedbacksController);
const FEEDBACK_GRAPHQL = at(CandidateFeedbacksResolver);

/** Every read of the verdicts, on both surfaces. */
const FEEDBACK_READS: Record<string, Surface> = {
	'GET /candidate-feedbacks': FEEDBACK_REST('findAll'),
	'GET /candidate-feedbacks/:id': FEEDBACK_REST('findById'),
	'GET /candidate-feedbacks/interview/:interviewId': FEEDBACK_REST('findByInterviewId'),
	'GET /candidate-feedbacks/pagination': FEEDBACK_REST('pagination'),
	'GET /candidate-feedbacks/count': FEEDBACK_REST('getCount'),
	'query candidateFeedbacks': FEEDBACK_GRAPHQL('candidateFeedbacks'),
	'query candidateFeedback': FEEDBACK_GRAPHQL('candidateFeedback'),
	'query candidateFeedbackCount': FEEDBACK_GRAPHQL('candidateFeedbackCount')
};

/** The criteria reads that stated no role before. */
const CRITERIA_READS: Record<string, Surface> = {
	'GET /candidate-technologies/count': at(CandidateTechnologiesController)('getCount'),
	'GET /candidate-technologies/pagination': at(CandidateTechnologiesController)('pagination'),
	'GET /candidate-technologies/:id': at(CandidateTechnologiesController)('findById'),
	'GET /candidate-personal-qualities/count': at(CandidatePersonalQualitiesController)('getCount'),
	'GET /candidate-personal-qualities/pagination': at(CandidatePersonalQualitiesController)('pagination'),
	'GET /candidate-personal-qualities/:id': at(CandidatePersonalQualitiesController)('findById'),
	'query candidateTechnology': at(CandidateInterviewVocabularyResolver)('candidateTechnology'),
	'query candidateTechnologyCount': at(CandidateInterviewVocabularyResolver)('candidateTechnologyCount'),
	'query candidatePersonalQuality': at(CandidateInterviewVocabularyResolver)('candidatePersonalQuality'),
	'query candidatePersonalQualityCount': at(CandidateInterviewVocabularyResolver)('candidatePersonalQualityCount')
};

function contextFor({ target, handler }: Surface): ExecutionContext {
	return {
		getType: () => 'http',
		getHandler: () => (target as any).prototype[handler],
		getClass: () => target,
		switchToHttp: () => ({ getRequest: () => ({ headers: {}, method: 'GET' }) })
	} as unknown as ExecutionContext;
}

function actAs(role: RolesEnum, permissions: readonly string[]) {
	const user = {
		id: 'user-1',
		tenantId: TENANT_ID,
		roleId: ROLE_ID,
		role: { id: ROLE_ID, name: role, tenantId: TENANT_ID },
		permissions: [...permissions]
	};
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as any);
	jest.spyOn(RequestContext, 'currentPermissions').mockReturnValue([...permissions] as PermissionsEnum[]);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID as ID);
	jest.spyOn(RequestContext, 'currentRoleId').mockReturnValue(ROLE_ID as ID);
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1' as ID);
	jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(role);
	jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null);
}

const permissionGuard = () =>
	new PermissionGuard({ get: jest.fn(async () => null), set: jest.fn() } as any, new Reflector(), {
		checkRolePermission: jest.fn(async () => false)
	} as any);

/** Which of the reads a caller with exactly this role and these permissions is let through, by one guard. */
async function verdicts(
	reads: Record<string, Surface>,
	guard: () => { canActivate(context: ExecutionContext): Promise<boolean> },
	role: RolesEnum,
	permissions: readonly string[]
): Promise<Record<string, boolean>> {
	actAs(role, permissions);
	const answer: Record<string, boolean> = {};
	for (const [read, surface] of Object.entries(reads)) {
		answer[read] = await guard().canActivate(contextFor(surface));
	}
	return answer;
}

const defaultsOf = (role: RolesEnum): readonly string[] =>
	DEFAULT_ROLE_PERMISSIONS.find((entry) => entry.role === role)?.defaultEnabledPermissions ?? [];

const every = (reads: Record<string, Surface>, verdict: boolean) =>
	Object.fromEntries(Object.keys(reads).map((read) => [read, verdict]));

describe('Candidate feedback reads take ORG_CANDIDATES_VIEW', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		// The refusals are logged by the guard; the verdicts are what is asserted.
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});
	afterEach(() => jest.restoreAllMocks());

	it('states ORG_CANDIDATES_VIEW on every read, on both surfaces', () => {
		for (const [read, surface] of Object.entries(FEEDBACK_READS)) {
			expect({
				read,
				permissions: Reflect.getMetadata(
					PERMISSIONS_METADATA,
					(surface.target as any).prototype[surface.handler]
				)
			}).toEqual({ read, permissions: [PermissionsEnum.ORG_CANDIDATES_VIEW] });
		}
	});

	it('refuses every read to a member without ORG_CANDIDATES_VIEW, the feedback edit permission included', async () => {
		expect(
			await verdicts(FEEDBACK_READS, permissionGuard, RolesEnum.EMPLOYEE, [
				PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT,
				PermissionsEnum.ORG_CANDIDATES_INTERVIEW_EDIT,
				PermissionsEnum.ORG_CANDIDATES_INTERVIEW_VIEW
			])
		).toEqual(every(FEEDBACK_READS, false));
	});

	it('lets a holder of ORG_CANDIDATES_VIEW alone through every read', async () => {
		expect(
			await verdicts(FEEDBACK_READS, permissionGuard, RolesEnum.EMPLOYEE, [PermissionsEnum.ORG_CANDIDATES_VIEW])
		).toEqual(every(FEEDBACK_READS, true));
	});

	it.each([RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN])('lets the default %s role read the verdicts', async (role) => {
		expect(await verdicts(FEEDBACK_READS, permissionGuard, role, defaultsOf(role))).toEqual(
			every(FEEDBACK_READS, true)
		);
	});

	it.each([
		RolesEnum.EMPLOYEE,
		RolesEnum.MANAGER,
		RolesEnum.VIEWER,
		RolesEnum.CANDIDATE,
		RolesEnum.INTERVIEWER,
		RolesEnum.DATA_ENTRY
	])('refuses the verdicts to the default %s role', async (role) => {
		expect(await verdicts(FEEDBACK_READS, permissionGuard, role, defaultsOf(role))).toEqual(
			every(FEEDBACK_READS, false)
		);
	});
});

describe('Candidate technology and personal quality reads take the three roles their other routes name', () => {
	const roleGuard = () => new RoleGuard(new Reflector());

	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it.each([RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN])('lets %s through', async (role) => {
		expect(await verdicts(CRITERIA_READS, roleGuard, role, defaultsOf(role))).toEqual(every(CRITERIA_READS, true));
	});

	it.each([RolesEnum.EMPLOYEE, RolesEnum.MANAGER, RolesEnum.VIEWER, RolesEnum.INTERVIEWER, RolesEnum.DATA_ENTRY])(
		'refuses %s',
		async (role) => {
			expect(await verdicts(CRITERIA_READS, roleGuard, role, defaultsOf(role))).toEqual(
				every(CRITERIA_READS, false)
			);
		}
	);
});
