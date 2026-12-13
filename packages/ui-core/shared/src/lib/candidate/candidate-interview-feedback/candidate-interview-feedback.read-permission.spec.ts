import { HttpErrorResponse } from '@angular/common/http';
import { CandidateStatusEnum, ICandidateFeedback, IOrganization, PermissionsEnum } from '@gauzy/contracts';
import { CandidateInterviewFeedbackComponent } from './candidate-interview-feedback.component';

/**
 * The panel's verdicts are read with ORG_CANDIDATES_VIEW (`GET /candidate-feedbacks` and its kin). The dialog that files
 * a verdict reads them to disable the interviewers who have filed one; without the permission it must open without
 * them, not fail on a request the API refuses.
 */
const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
const INTERVIEW = 'interview-1';
const FEEDBACKS = [
	{ interviewId: INTERVIEW, interviewer: { employeeId: 'employee-1' }, status: CandidateStatusEnum.REJECTED }
] as ICandidateFeedback[];

function dialog(granted: PermissionsEnum[], getAll: jest.Mock) {
	const store = {
		selectedOrganization: ORGANIZATION,
		hasPermission: jest.fn((permission: PermissionsEnum) => granted.includes(permission))
	};
	const component = new CandidateInterviewFeedbackComponent(
		{ close: jest.fn() } as any,
		{} as any,
		{ success: jest.fn(), danger: jest.fn() } as any,
		{ instant: jest.fn((key: string) => key) } as any,
		{} as any,
		{ getAll } as any,
		{} as any,
		store as any
	);
	component.organization = ORGANIZATION;
	component.candidateId = 'candidate-1';
	component.interviewId = INTERVIEW;
	return component;
}

/** The dialog's own reader of the verdicts, which `ngOnInit` starts. */
const loadFeedbacks = (component: CandidateInterviewFeedbackComponent): Promise<void> =>
	(component as unknown as { loadFeedbacks(): Promise<void> }).loadFeedbacks();

describe('CandidateInterviewFeedbackComponent — reads the verdicts only with ORG_CANDIDATES_VIEW', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it('makes no request without the permission, and disables no interviewer', async () => {
		const getAll = jest.fn().mockResolvedValue({ items: FEEDBACKS, total: 1 });
		const component = dialog([PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT], getAll);

		await loadFeedbacks(component);

		expect(getAll).not.toHaveBeenCalled();
		expect(component.disabledIds).toEqual([]);
	});

	it('reads them with the permission, and disables the interviewers who filed one', async () => {
		const getAll = jest.fn().mockResolvedValue({ items: FEEDBACKS, total: 1 });
		const component = dialog([PermissionsEnum.ORG_CANDIDATES_VIEW], getAll);

		await loadFeedbacks(component);

		expect(getAll).toHaveBeenCalledWith(['interviewer'], {
			candidateId: 'candidate-1',
			organizationId: ORGANIZATION.id,
			tenantId: ORGANIZATION.tenantId
		});
		expect(component.disabledIds).toEqual(['employee-1']);
		expect(component.isRejected).toBe(true);
	});

	it('opens without them, and does not fail, when the API refuses the read', async () => {
		const getAll = jest.fn().mockRejectedValue(new HttpErrorResponse({ status: 403, statusText: 'Forbidden' }));
		const component = dialog([PermissionsEnum.ORG_CANDIDATES_VIEW], getAll);

		await expect(loadFeedbacks(component)).resolves.toBeUndefined();
		expect(component.disabledIds).toEqual([]);
	});
});
