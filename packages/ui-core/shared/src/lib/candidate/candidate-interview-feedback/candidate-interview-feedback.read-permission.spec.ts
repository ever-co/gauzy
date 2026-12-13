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

/**
 * A verdict is filed in steps: an empty row, its ratings, then its content and interviewer. A user without
 * ORG_CANDIDATES_VIEW cannot see which interviewers have filed one, so the last step can be refused (the seat is
 * taken). The empty row must not stay behind.
 */
describe('CandidateInterviewFeedbackComponent — a refused verdict leaves no empty row', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	function filing(update: jest.Mock) {
		const feedbacks = {
			create: jest.fn().mockResolvedValue({ id: 'feedback-1' }),
			update,
			delete: jest.fn().mockResolvedValue(undefined)
		};
		const dialogRef = { close: jest.fn() };
		const toastr = { success: jest.fn(), danger: jest.fn() };
		const candidates = {
			setCandidateAsRejected: jest.fn().mockResolvedValue(undefined),
			setCandidateAsHired: jest.fn().mockResolvedValue(undefined),
			setCandidateAsApplied: jest.fn().mockResolvedValue(undefined)
		};
		const component = new CandidateInterviewFeedbackComponent(
			dialogRef as any,
			{} as any,
			toastr as any,
			{ instant: jest.fn((key: string) => key) } as any,
			candidates as any,
			feedbacks as any,
			{ createBulk: jest.fn() } as any,
			{ selectedOrganization: ORGANIZATION, hasPermission: jest.fn(() => false) } as any
		);
		const values: Record<string, unknown> = {
			description: 'Fine',
			rating: 4,
			technologies: [],
			personalQualities: []
		};
		Object.assign(component, {
			organization: ORGANIZATION,
			candidateId: 'candidate-1',
			interviewId: INTERVIEW,
			status: CandidateStatusEnum.HIRED,
			technologiesList: [],
			personalQualitiesList: [],
			feedbackInterviewer: { id: 'seat-1', employeeId: 'employee-1' },
			// The candidate's status after the verdict is set from the panel's size.
			currentInterview: { employees: [{ id: 'employee-1' }, { id: 'employee-2' }] },
			form: { valid: true, get: (key: string) => ({ value: values[key] }), reset: jest.fn() }
		});
		return { component, feedbacks, dialogRef, toastr, candidates };
	}

	it('removes the empty row when the API refuses the interviewer', async () => {
		const taken = new HttpErrorResponse({ status: 400, error: { message: 'The seat is taken' } });
		const { component, feedbacks, dialogRef, toastr } = filing(jest.fn().mockRejectedValue(taken));

		await component.createFeedback();

		expect(feedbacks.delete).toHaveBeenCalledWith('feedback-1', INTERVIEW);
		expect(dialogRef.close).not.toHaveBeenCalled();
		expect(toastr.danger).toHaveBeenCalled();
	});

	it('still reports the refusal when the row cannot be removed either', async () => {
		const { component, feedbacks, toastr } = filing(jest.fn().mockRejectedValue(new Error('refused')));
		feedbacks.delete.mockRejectedValue(new Error('also refused'));

		await expect(component.createFeedback()).resolves.toBeUndefined();

		expect(toastr.danger).toHaveBeenCalled();
	});

	it('keeps the verdict when every step goes through', async () => {
		const { component, feedbacks, dialogRef, candidates } = filing(
			jest.fn().mockResolvedValue({ id: 'feedback-1' })
		);

		await component.createFeedback();

		expect(feedbacks.delete).not.toHaveBeenCalled();
		expect(dialogRef.close).toHaveBeenCalledWith({ id: 'feedback-1' });
		// One hire vote of a panel of two: the candidate stays applied.
		expect(candidates.setCandidateAsApplied).toHaveBeenCalledWith('candidate-1');
	});
});
