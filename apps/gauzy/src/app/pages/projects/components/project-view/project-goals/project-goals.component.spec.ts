import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { ProjectGoalsComponent } from './project-goals.component';

/** The tab's reads and saves, on a bare instance: no template or DI is needed. */
describe('ProjectGoalsComponent', () => {
	const project = { id: 'p-1', name: 'Website' };

	/** The dialogs answer in turn: the objective dialog, then the key result dialog, … */
	function create(answers: unknown[] = [], overrides: Record<string, unknown> = {}) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(ProjectGoalsComponent.prototype);
		const queue = [...answers];
		Object.assign(component, {
			project,
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			organizationName: 'Org',
			archived: false,
			busy: false,
			goals: [],
			rows: new Map(),
			settings: null,
			objectiveCount: 0,
			sequence: 0,
			destroyed: false,
			collapsedGoalIds: new Set<string>(),
			progressPendingGoalIds: new Set<string>(),
			detailGoalId: null,
			detailGoal: null,
			detailSequence: 0,
			detailOverlays: false,
			dialogService: { open: jest.fn(() => ({ onClose: of(queue.shift() ?? null) })) },
			goalService: {
				getAllGoals: jest.fn(),
				createGoal: jest.fn().mockResolvedValue({ id: 'g-new' }),
				update: jest.fn().mockResolvedValue({}),
				delete: jest.fn().mockResolvedValue({})
			},
			goalSettingsService: {
				getAllGeneralSettings: jest.fn().mockResolvedValue({ items: [] }),
				getAllTimeFrames: jest.fn().mockResolvedValue({ items: [] })
			},
			keyResultService: {
				createKeyResult: jest.fn().mockResolvedValue({ id: 'kr-new' }),
				update: jest.fn().mockResolvedValue({}),
				delete: jest.fn().mockResolvedValue({}),
				// The key result as its details read it: with its updates and its objective.
				findKeyResult: jest.fn((id: string) => Promise.resolve({ items: [{ id, updates: [], goal: { id: 'g-1' } }] }))
			},
			toastrService: { success: jest.fn(), info: jest.fn(), warning: jest.fn(), danger: jest.fn() },
			errorHandlingService: { handleError: jest.fn() },
			store: { hasPermission: jest.fn((permission) => permission === PermissionsEnum.GOALS_EDIT) },
			translateService: { getCurrentLang: () => 'en', instant: (key: string) => key },
			cdr: { markForCheck: jest.fn() },
			...overrides
		});
		return component;
	}

	it('lists the objectives with a key result on the project, each with only those key results', async () => {
		const component = create();
		component.goalService.getAllGoals.mockResolvedValue({
			items: [
				{ id: 'g-1', name: 'B', deadline: 'Q1', keyResults: [{ id: 'kr-1', projectId: 'p-1' }, { id: 'kr-2', projectId: 'p-2' }] },
				{ id: 'g-2', name: 'A', deadline: 'Q1', keyResults: [{ id: 'kr-3', projectId: 'p-2' }] },
				{ id: 'g-3', name: 'C', deadline: 'Q0', keyResults: [{ id: 'kr-4', projectId: 'p-1' }] }
			]
		});

		await component.load();

		expect(component.goals.map(({ goal }) => goal.id)).toEqual(['g-3', 'g-1']);
		expect(component.goals[1].keyResults.map(({ id }) => id)).toEqual(['kr-1']);
		expect(component.objectiveCount).toBe(3);
		expect(component.rows.has('kr-2')).toBe(true);
		expect(component.loading).toBe(false);
		expect(component.failed).toBe(false);
	});

	it('says the goals are unavailable when they cannot be read', async () => {
		const component = create();
		component.goalService.getAllGoals.mockRejectedValue(new Error('nope'));

		await component.load();

		expect(component.failed).toBe(true);
		expect(component.loading).toBe(false);
	});

	it('saves nothing when the key result dialog of a new objective is cancelled', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, null]);
		component.load = jest.fn();

		await component.addObjective();

		expect(component.dialogService.open).toHaveBeenCalledTimes(2);
		expect(component.goalService.createGoal).not.toHaveBeenCalled();
		expect(component.keyResultService.createKeyResult).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('saves a new objective with its first key result on the project', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, { name: 'Ship', projectId: null }]);
		component.load = jest.fn();

		await component.addObjective();

		expect(component.goalService.createGoal).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'Grow', organizationId: 'org-1', progress: 0 })
		);
		expect(component.keyResultService.createKeyResult).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'Ship', goalId: 'g-new', projectId: 'p-1' })
		);
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.OBJECTIVE_ADDED');
		expect(component.load).toHaveBeenCalledWith(true);
	});

	it('saves the new key result on the project the objective was added from, if another was opened meanwhile', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, { name: 'Ship' }]);
		component.load = jest.fn();
		component.goalService.createGoal.mockImplementation(() => {
			component.project = { id: 'p-2', name: 'Mobile' };
			return Promise.resolve({ id: 'g-new' });
		});

		await component.addObjective();

		expect(component.keyResultService.createKeyResult).toHaveBeenCalledWith(
			expect.objectContaining({ goalId: 'g-new', projectId: 'p-1' })
		);
	});

	it('keeps an added or edited key result on the project its dialog was opened from', async () => {
		const component = create([{ name: 'Ship' }, { name: 'Ship again' }]);
		component.load = jest.fn();
		component.goalService.getAllGoals.mockResolvedValue({ items: [] });
		component.dialogService.open.mockImplementation(() => {
			component.project = { id: 'p-2', name: 'Mobile' };
			return { onClose: of({ name: 'Ship' }) };
		});

		await component.addKeyResult({ id: 'g-1', deadline: 'Q1', keyResults: [] });
		component.project = project;
		await component.editKeyResult({ id: 'g-1', deadline: 'Q1' }, { id: 'kr-1', projectId: 'p-1' });

		expect(component.keyResultService.createKeyResult).toHaveBeenCalledWith(
			expect.objectContaining({ goalId: 'g-1', projectId: 'p-1' })
		);
		expect(component.keyResultService.update).toHaveBeenCalledWith('kr-1', expect.objectContaining({ projectId: 'p-1' }));
	});

	it('opens the key result dialog with the project locked, on the objective deadline', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, null]);

		await component.addObjective();

		const [, options] = component.dialogService.open.mock.calls[1];
		expect(options.context).toEqual(
			expect.objectContaining({
				data: null,
				goalDeadline: 'Q1',
				project: { id: 'p-1', name: 'Website' },
				// The objective is not saved yet: the dialog must not create one of its own.
				hideAssignAsObjective: true
			})
		);
	});

	it('offers "Assign as objective" when adding a key result to a saved objective', async () => {
		const component = create([null]);

		await component.addKeyResult({ id: 'g-1', deadline: 'Q1', keyResults: [] });

		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context.hideAssignAsObjective).toBe(false);
	});

	it('takes the new objective back when its key result cannot be saved', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, { name: 'Ship' }]);
		component.load = jest.fn();
		component.keyResultService.createKeyResult.mockRejectedValue('failed');

		await component.addObjective();

		expect(component.goalService.delete).toHaveBeenCalledWith('g-new');
		expect(component.toastrService.success).not.toHaveBeenCalled();
		expect(component.load).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('says so when the new objective cannot be taken back either', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }, { name: 'Ship' }]);
		component.load = jest.fn();
		component.goalService.createGoal.mockResolvedValue({ id: 'g-new', name: 'Grow' });
		component.keyResultService.createKeyResult.mockRejectedValue('failed');
		component.goalService.delete.mockRejectedValue(new Error('nope'));

		await component.addObjective();

		expect(component.toastrService.danger).toHaveBeenCalledWith('PROJECT_VIEW.GOAL_ROLLBACK_FAILED', 'TOASTR.TITLE.ERROR', {
			name: 'Grow'
		});
		expect(component.objectiveCount).toBe(1);
		expect(component.busy).toBe(false);
	});

	it('stops at the objectives limit', async () => {
		const component = create([], { settings: { maxObjectives: 2 }, objectiveCount: 2 });

		await component.addObjective();

		expect(component.dialogService.open).not.toHaveBeenCalled();
		expect(component.toastrService.info).toHaveBeenCalledWith(
			'TOASTR.MESSAGE.MAX_OBJECTIVE_LIMIT',
			'TOASTR.TITLE.MAX_LIMIT_REACHED'
		);
	});

	it('adds a key result to an objective on the project', async () => {
		const component = create([{ name: 'Ship' }]);
		component.load = jest.fn();

		await component.addKeyResult({ id: 'g-1', deadline: 'Q1', keyResults: [] });

		expect(component.keyResultService.createKeyResult).toHaveBeenCalledWith(
			expect.objectContaining({ goalId: 'g-1', projectId: 'p-1' })
		);
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.KEY_RESULT_ADDED');
	});

	it('reads each key result with its lead, so editing one from the list keeps the lead', async () => {
		const lead = { id: 'e-2' };
		const component = create();
		component.goalService.getAllGoals.mockResolvedValue({
			items: [{ id: 'g-1', name: 'Grow', deadline: 'Q1', keyResults: [{ id: 'kr-1', projectId: 'p-1', lead }] }]
		});

		await component.load();
		const [relations] = component.goalService.getAllGoals.mock.calls[0];
		expect(relations).toEqual(expect.arrayContaining(['keyResults.owner', 'keyResults.lead']));

		await component.editKeyResult(component.goals[0].goal, component.goals[0].keyResults[0]);
		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context.data.lead).toBe(lead);
	});

	it('keeps an edited key result on the project, then writes the progress of the key results as stored', async () => {
		const keyResult = { id: 'kr-1', projectId: 'p-1', progress: 50, weight: '1' };
		const component = create([{ name: 'Ship', projectId: undefined, goal: {}, updates: [] }]);
		component.load = jest.fn();
		// As stored once the key result is saved: its new progress, and another key result filed meanwhile.
		component.goalService.getAllGoals.mockResolvedValue({
			items: [
				{
					id: 'g-1',
					name: 'Grow',
					keyResults: [
						{ id: 'kr-1', progress: 100, weight: '1' },
						{ id: 'kr-2', progress: 0, weight: '1' }
					]
				}
			]
		});

		await component.editKeyResult({ id: 'g-1', deadline: 'Q1', keyResults: [keyResult] }, keyResult);

		const [id, data] = component.keyResultService.update.mock.calls[0];
		expect(id).toBe('kr-1');
		expect(data).toEqual({ name: 'Ship', projectId: 'p-1' });
		expect(component.goalService.getAllGoals).toHaveBeenCalledWith(['keyResults'], {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			id: 'g-1'
		});
		// Only the progress, with the name the update requires: the objective's other fields are left as stored.
		expect(component.goalService.update).toHaveBeenCalledWith('g-1', {
			name: 'Grow',
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			progress: 50
		});
		expect(component.keyResultService.update.mock.invocationCallOrder[0]).toBeLessThan(
			component.goalService.update.mock.invocationCallOrder[0]
		);
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.KEY_RESULT_UPDATED');
		expect(component.load).toHaveBeenCalledWith(true);
	});

	it('leaves the objective alone when the edited key result cannot be saved', async () => {
		const keyResult = { id: 'kr-1', projectId: 'p-1', progress: 50, weight: '1' };
		const component = create([{ name: 'Ship' }]);
		component.load = jest.fn();
		component.keyResultService.update.mockRejectedValue(new Error('nope'));

		await component.editKeyResult({ id: 'g-1', deadline: 'Q1', keyResults: [keyResult] }, keyResult);

		expect(component.goalService.update).not.toHaveBeenCalled();
		expect(component.errorHandlingService.handleError).toHaveBeenCalled();
		expect(component.load).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('says the key result saved but its objective progress did not, and keeps that progress pending', async () => {
		const keyResult = { id: 'kr-1', projectId: 'p-1', progress: 50, weight: '1' };
		const goal = { id: 'g-1', name: 'Grow', deadline: 'Q1', keyResults: [keyResult] };
		const component = create([{ name: 'Ship' }]);
		component.load = jest.fn();
		component.goalService.getAllGoals.mockResolvedValue({ items: [{ id: 'g-1', name: 'Grow', keyResults: [keyResult] }] });
		component.goalService.update.mockRejectedValue(new Error('nope'));

		await component.editKeyResult(goal, keyResult);

		expect(component.keyResultService.update).toHaveBeenCalled();
		expect(component.toastrService.success).not.toHaveBeenCalled();
		expect(component.toastrService.warning).toHaveBeenCalledWith('PROJECT_VIEW.GOAL_PROGRESS_NOT_SAVED', { name: 'Grow' });
		expect(component.errorHandlingService.handleError).not.toHaveBeenCalled();
		expect(component.isProgressPending(goal)).toBe(true);
		expect(component.load).toHaveBeenCalledWith(true);
		expect(component.busy).toBe(false);
	});

	it('writes a pending progress again from its row, without the key result being edited again', async () => {
		const keyResult = { id: 'kr-1', progress: 40, weight: '1' };
		const goal = { id: 'g-1', name: 'Grow', deadline: 'Q1' };
		const component = create();
		component.load = jest.fn();
		component.progressPendingGoalIds.add('g-1');
		component.goalService.getAllGoals.mockResolvedValue({ items: [{ id: 'g-1', name: 'Grow', keyResults: [keyResult] }] });
		component.goalService.update.mockRejectedValueOnce(new Error('nope'));

		await component.retryGoalProgress(goal);

		expect(component.toastrService.warning).toHaveBeenCalledWith('PROJECT_VIEW.GOAL_PROGRESS_RETRY_FAILED', { name: 'Grow' });
		expect(component.isProgressPending(goal)).toBe(true);
		expect(component.load).not.toHaveBeenCalled();

		await component.retryGoalProgress(goal);

		expect(component.goalService.update).toHaveBeenLastCalledWith('g-1', expect.objectContaining({ name: 'Grow', progress: 40 }));
		expect(component.keyResultService.update).not.toHaveBeenCalled();
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.OBJECTIVE_UPDATED');
		expect(component.isProgressPending(goal)).toBe(false);
		expect(component.load).toHaveBeenCalledWith(true);
		expect(component.busy).toBe(false);
	});

	it('writes no pending progress on an archived project', async () => {
		const component = create([], { archived: true });
		component.progressPendingGoalIds.add('g-1');

		await component.retryGoalProgress({ id: 'g-1', name: 'Grow' });

		expect(component.goalService.update).not.toHaveBeenCalled();
		expect(component.isProgressPending({ id: 'g-1' })).toBe(true);
	});

	it('drops a pending progress once its objective is no longer read', async () => {
		const component = create();
		component.progressPendingGoalIds.add('g-gone');
		component.progressPendingGoalIds.add('g-1');
		component.goalService.getAllGoals.mockResolvedValue({
			items: [{ id: 'g-1', name: 'Grow', deadline: 'Q1', keyResults: [{ id: 'kr-1', projectId: 'p-1' }] }]
		});

		await component.load(true);

		expect(component.isProgressPending({ id: 'g-gone' })).toBe(false);
		expect(component.isProgressPending({ id: 'g-1' })).toBe(true);
	});

	it('changes nothing on an archived project', async () => {
		const component = create([{ name: 'Grow', deadline: 'Q1' }], { archived: true });

		await component.addObjective();
		await component.addKeyResult({ id: 'g-1', keyResults: [] });
		await component.deleteGoal({ id: 'g-1' });
		await component.deleteKeyResult({ id: 'kr-1' });

		expect(component.canEdit).toBe(false);
		expect(component.dialogService.open).not.toHaveBeenCalled();
	});

	it('deletes an objective once confirmed', async () => {
		const component = create(['yes']);
		component.load = jest.fn();
		component.objectiveCount = 3;

		await component.deleteGoal({ id: 'g-1' });

		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context.data).toEqual({ title: 'GOALS_PAGE.DELETE_OBJECTIVE', message: 'GOALS_PAGE.ARE_YOU_SURE' });
		expect(component.goalService.delete).toHaveBeenCalledWith('g-1');
		expect(component.objectiveCount).toBe(2);
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.OBJECTIVE_DELETED');
		expect(component.load).toHaveBeenCalledWith(true);
		expect(component.busy).toBe(false);
	});

	it('deletes nothing when the delete is not confirmed', async () => {
		const component = create(['no', null]);
		component.load = jest.fn();

		await component.deleteGoal({ id: 'g-1' });
		await component.deleteKeyResult({ id: 'kr-1' });

		expect(component.goalService.delete).not.toHaveBeenCalled();
		expect(component.keyResultService.delete).not.toHaveBeenCalled();
		expect(component.load).not.toHaveBeenCalled();
	});

	it('deletes a key result once confirmed', async () => {
		const component = create(['yes']);
		component.load = jest.fn();

		await component.deleteKeyResult({ id: 'kr-1' });

		expect(component.keyResultService.delete).toHaveBeenCalledWith('kr-1');
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.KEY_RESULT_DELETED');
		expect(component.load).toHaveBeenCalledWith(true);
	});

	it('shows a failed delete and keeps the list', async () => {
		const component = create(['yes']);
		component.load = jest.fn();
		component.goalService.delete.mockRejectedValue(new Error('nope'));

		await component.deleteGoal({ id: 'g-1' });

		expect(component.errorHandlingService.handleError).toHaveBeenCalled();
		expect(component.toastrService.success).not.toHaveBeenCalled();
		expect(component.load).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('reads the list without the details-only relations, and an opened objective in full', async () => {
		const component = create();
		const full = { id: 'g-1', name: 'A', keyResults: [] };
		component.goalService.getAllGoals.mockResolvedValue({ items: [full] });

		await component.load();
		const [listRelations] = component.goalService.getAllGoals.mock.calls[0];
		expect(listRelations).not.toContain('keyResults.updates');
		expect(listRelations).not.toContain('alignedKeyResult');

		await component.openGoalDetails({ id: 'g-1' });
		const [detailRelations, findInput] = component.goalService.getAllGoals.mock.calls[1];
		expect(detailRelations).toEqual(expect.arrayContaining(['keyResults.updates', 'alignedKeyResult']));
		expect(findInput).toEqual({ organizationId: 'org-1', tenantId: 'tenant-1', id: 'g-1' });
		expect(component.detailGoal).toBe(full);

		component.closeGoalDetails();
		expect(component.detailGoalId).toBeNull();
		expect(component.detailGoal).toBeNull();
	});

	it('closes the details of an objective that cannot be read', async () => {
		const component = create();
		component.goalService.getAllGoals.mockResolvedValue({ items: [] });

		await component.openGoalDetails({ id: 'g-1' });

		expect(component.detailGoalId).toBeNull();
		expect(component.detailGoal).toBeNull();
	});

	it('drops the open details when another project is read', async () => {
		const component = create();
		component.goalService.getAllGoals.mockResolvedValue({ items: [{ id: 'g-1', name: 'A', keyResults: [] }] });
		component.detailGoalId = 'g-1';
		component.detailGoal = { id: 'g-1' };

		await component.load(false);

		expect(component.detailGoalId).toBeNull();
		expect(component.detailGoal).toBeNull();
	});

	it('keeps the open details, read again, on a refresh', async () => {
		const component = create();
		const fresh = { id: 'g-1', name: 'A', keyResults: [] };
		component.goalService.getAllGoals.mockResolvedValue({ items: [fresh] });
		component.detailGoalId = 'g-1';
		component.detailGoal = { id: 'g-1' };

		await component.load(true);
		await new Promise((resolve) => setTimeout(resolve));

		expect(component.detailGoalId).toBe('g-1');
		expect(component.detailGoal).toBe(fresh);
	});

	it('closes the details of an objective that is gone on the next read', async () => {
		const component = create();
		component.goalService.getAllGoals.mockResolvedValue({ items: [] });
		component.detailGoalId = 'g-1';

		await component.load();

		expect(component.detailGoalId).toBeNull();
	});

	it('closes the details of an objective deleted from them, and reads again', () => {
		const component = create();
		component.load = jest.fn();
		component.detailGoalId = 'g-1';
		component.objectiveCount = 2;

		component.onGoalDetailsChanged({ change: 'deleted', goalId: 'g-1' });

		expect(component.detailGoalId).toBeNull();
		expect(component.objectiveCount).toBe(1);
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.OBJECTIVE_DELETED');
		expect(component.load).toHaveBeenCalledWith(true);
	});

	it('keeps the details open when one of their key results changed', () => {
		const component = create();
		component.load = jest.fn();
		component.detailGoalId = 'g-1';

		component.onGoalDetailsChanged({ change: 'updated', goalId: 'g-1' });

		expect(component.detailGoalId).toBe('g-1');
		expect(component.load).toHaveBeenCalledWith(true);
	});

	it('edits the objective from its details', async () => {
		const goal = { id: 'g-1', name: 'Grow' };
		const component = create([{ name: 'Grow more' }]);
		component.load = jest.fn();

		await component.editGoal(goal);

		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context.data).toBe(goal);
		expect(component.goalService.update).toHaveBeenCalledWith('g-1', { name: 'Grow more' });
		expect(component.toastrService.success).toHaveBeenCalledWith('TOASTR.MESSAGE.OBJECTIVE_UPDATED');
	});

	it('reads the list again after a key result\'s details changed or deleted it', async () => {
		const component = create(['deleted', { id: 'kr-1' }, null]);
		component.load = jest.fn();

		await component.openKeyResultDetails({ id: 'kr-1' });
		expect(component.toastrService.success).toHaveBeenLastCalledWith('TOASTR.MESSAGE.KEY_RESULT_DELETED');
		await component.openKeyResultDetails({ id: 'kr-1' });
		expect(component.toastrService.success).toHaveBeenLastCalledWith('TOASTR.MESSAGE.KEY_RESULT_UPDATED');
		await component.openKeyResultDetails({ id: 'kr-1' });

		expect(component.load).toHaveBeenCalledTimes(2);
	});

	it('opens key result details read-only on an archived project', async () => {
		const component = create([null], { archived: true });

		await component.openKeyResultDetails({ id: 'kr-1' });

		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context).toEqual({
			keyResult: { id: 'kr-1', updates: [], goal: { id: 'g-1' } },
			readOnly: true
		});
	});

	it('reads a key result with its updates and objective before opening its details', async () => {
		const component = create([null]);

		await component.openKeyResultDetails({ id: 'kr-1', name: 'From the list' });

		expect(component.keyResultService.findKeyResult).toHaveBeenCalledWith('kr-1');
		const [, options] = component.dialogService.open.mock.calls[0];
		expect(options.context.keyResult).toEqual({ id: 'kr-1', updates: [], goal: { id: 'g-1' } });
		expect(component.busy).toBe(false);
	});

	it('opens no details for a key result read while another project was opened', async () => {
		const component = create([null]);
		let answer: (value: unknown) => void;
		component.keyResultService.findKeyResult.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

		const opening = component.openKeyResultDetails({ id: 'kr-1' });
		component.project = { id: 'p-2', name: 'Other' };
		answer({ items: [{ id: 'kr-1', updates: [], goal: { id: 'g-1' } }] });
		await opening;

		expect(component.dialogService.open).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('opens no details for a key result that cannot be read', async () => {
		const component = create();
		component.keyResultService.findKeyResult.mockRejectedValue('failed');

		await component.openKeyResultDetails({ id: 'kr-1' });

		expect(component.dialogService.open).not.toHaveBeenCalled();
		expect(component.busy).toBe(false);
	});

	it('closes the details of an objective deleted from its row', async () => {
		const component = create(['yes']);
		component.load = jest.fn();
		component.detailGoalId = 'g-1';

		await component.deleteGoal({ id: 'g-1' });

		expect(component.detailGoalId).toBeNull();
	});

	it('shows key results open, and hides them on a toggle', () => {
		const component = create();
		const goal = { id: 'g-1' };

		expect(component.isExpanded(goal)).toBe(true);
		component.toggleExpanded(goal);
		expect(component.isExpanded(goal)).toBe(false);
	});
});
