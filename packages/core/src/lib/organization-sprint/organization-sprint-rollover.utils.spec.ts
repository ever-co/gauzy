import { ITaskStatus, OrganizationSprintStatusEnum, TaskStatusEnum } from '@gauzy/contracts';
import {
	isSprintOpen,
	isTaskFinished,
	nextSprintDates,
	nextSprintName,
	pickNextSprint,
	sprintConflict,
	sprintConflictMessage,
	workedSecondsWithin
} from './organization-sprint-rollover.utils';

describe('sprint roll-over', () => {
	describe('isTaskFinished', () => {
		it('trusts a status record that says done', () => {
			expect(isTaskFinished({ status: 'Zrobione' as any, taskStatus: { isDone: true } as ITaskStatus })).toBe(true);
		});

		it('counts done, completed and cancelled as finished, whatever the case', () => {
			expect(isTaskFinished({ status: TaskStatusEnum.DONE })).toBe(true);
			expect(isTaskFinished({ status: 'Completed' as any })).toBe(true);
			expect(isTaskFinished({ status: TaskStatusEnum.CANCELLED })).toBe(true);
		});

		it('rolls everything else over', () => {
			expect(isTaskFinished({ status: TaskStatusEnum.OPEN })).toBe(false);
			expect(isTaskFinished({ status: TaskStatusEnum.IN_REVIEW })).toBe(false);
			expect(isTaskFinished({ status: undefined })).toBe(false);
		});
	});

	describe('nextSprintName', () => {
		it('counts on', () => {
			expect(nextSprintName('Sprint 50')).toBe('Sprint 51');
			expect(nextSprintName('S09')).toBe('S10');
			expect(nextSprintName('Sprint 099')).toBe('Sprint 100');
		});

		it('adds 2 to a name without a number', () => {
			expect(nextSprintName('Release')).toBe('Release 2');
			expect(nextSprintName('')).toBe('Sprint 2');
		});
	});

	describe('nextSprintDates', () => {
		it('starts the day after the sprint ends and lasts as long', () => {
			const dates = nextSprintDates({
				startDate: new Date('2026-12-01T00:00:00Z'),
				endDate: new Date('2026-12-14T00:00:00Z'),
				length: 14
			});

			expect(dates.startDate.toISOString()).toBe('2026-12-15T00:00:00.000Z');
			expect(dates.endDate.toISOString()).toBe('2026-12-28T00:00:00.000Z');
			expect(dates.length).toBe(14);
		});

		it('works from the start and length when there is no end', () => {
			const dates = nextSprintDates({ startDate: new Date('2026-12-01T00:00:00Z'), length: 7 });

			expect(dates.startDate.toISOString()).toBe('2026-12-08T00:00:00.000Z');
		});

		it('falls back to a week from now', () => {
			const now = new Date('2026-12-08T00:00:00Z');
			const dates = nextSprintDates({}, now);

			expect(dates.startDate).toEqual(now);
			expect(dates.length).toBe(7);
		});
	});

	describe('pickNextSprint', () => {
		const current = { id: 's50', startDate: new Date('2026-12-01') };

		it('takes the earliest later sprint that is not completed', () => {
			const next = pickNextSprint(current, [
				{ id: 's50', startDate: new Date('2026-12-01') },
				{ id: 's52', startDate: new Date('2026-12-29') },
				{ id: 's51', startDate: new Date('2026-12-15') },
				{ id: 's49', startDate: new Date('2026-11-17') }
			]);

			expect(next?.id).toBe('s51');
		});

		it('skips completed sprints, including those the old button only switched off', () => {
			const next = pickNextSprint(current, [
				{ id: 's51', startDate: new Date('2026-12-15'), status: OrganizationSprintStatusEnum.COMPLETED },
				{ id: 's52', startDate: new Date('2026-12-29'), isActive: false },
				{ id: 's53', startDate: new Date('2027-01-12') }
			]);

			expect(next?.id).toBe('s53');
		});

		it('finds none when there is no later sprint', () => {
			expect(pickNextSprint(current, [{ id: 's49', startDate: new Date('2026-11-17') }])).toBeNull();
		});
	});
});

describe('[GARD] one active sprint, the next ones planned ahead', () => {
	const sprint = (id: string, status: OrganizationSprintStatusEnum, isActive = true) => ({ id, status, isActive });

	it('counts a sprint open unless completed by status or switched off', () => {
		expect(isSprintOpen(sprint('a', OrganizationSprintStatusEnum.ACTIVE))).toBe(true);
		expect(isSprintOpen(sprint('a', OrganizationSprintStatusEnum.UPCOMING))).toBe(true);
		expect(isSprintOpen(sprint('a', OrganizationSprintStatusEnum.COMPLETED))).toBe(false);
		expect(isSprintOpen(sprint('a', OrganizationSprintStatusEnum.UPCOMING, false))).toBe(false);
	});

	const dated = (id: string, status: OrganizationSprintStatusEnum, start: string, end: string, isActive = true) => ({
		id,
		name: `Sprint ${id}`,
		status,
		isActive,
		startDate: new Date(start),
		endDate: new Date(end)
	});
	const running = dated('51', OrganizationSprintStatusEnum.ACTIVE, '2026-12-14T00:00:00Z', '2026-12-18T23:59:59Z');
	const week = (start: string, end: string, status = OrganizationSprintStatusEnum.UPCOMING) => ({
		status,
		startDate: new Date(start),
		endDate: new Date(end)
	});

	it('lets the next sprint be planned in the days after the running one', () => {
		expect(sprintConflict([running], week('2026-12-21T00:00:00Z', '2026-12-25T23:59:59Z'))).toBeNull();
	});

	it('refuses days overlapping an open sprint, both ends counted', () => {
		const conflict = sprintConflict([running], week('2026-12-18T23:59:59Z', '2026-12-25T23:59:59Z'));
		expect(conflict).toEqual({ kind: 'overlap', sprint: running });
		expect(sprintConflictMessage(conflict!)).toBe(
			'The sprint overlaps the sprint "Sprint 51" (2026-12-14 – 2026-12-18): plan it for the days after "Sprint 51" ends.'
		);
	});

	it('refuses a second active sprint, even in other days', () => {
		const conflict = sprintConflict(
			[running],
			week('2026-12-21T00:00:00Z', '2026-12-25T23:59:59Z', OrganizationSprintStatusEnum.ACTIVE)
		);
		expect(conflict?.kind).toBe('active');
	});

	it('refuses when it or an open sprint has no dates', () => {
		expect(sprintConflict([running], { status: OrganizationSprintStatusEnum.UPCOMING })?.kind).toBe('undated');
		expect(
			sprintConflict([sprint('x', OrganizationSprintStatusEnum.UPCOMING)], week('2026-12-21', '2026-12-25'))?.kind
		).toBe('undated');
	});

	it('leaves out completed sprints, switched-off ones and the sprint itself', () => {
		const sprints = [
			{ ...running, id: 'done', status: OrganizationSprintStatusEnum.COMPLETED },
			{ ...running, id: 'old', isActive: false },
			running
		];
		const sameDays = week('2026-12-14T00:00:00Z', '2026-12-18T23:59:59Z', OrganizationSprintStatusEnum.ACTIVE);
		expect(sprintConflict(sprints, sameDays, '51')).toBeNull();
		expect(sprintConflict([], sameDays)).toBeNull();
	});
});

describe('[GARD] worked seconds within the sprint', () => {
	const start = '2026-12-14T00:00:00.000Z';
	const end = '2026-12-18T23:59:59.999Z';

	it('adds the entries inside the dates and clips the ones crossing an edge', () => {
		const logs = [
			{ startedAt: '2026-12-15T08:00:00Z', stoppedAt: '2026-12-15T10:00:00Z' }, // 2 h
			{ startedAt: '2026-12-13T23:00:00Z', stoppedAt: '2026-12-14T01:00:00Z' }, // 1 h inside
			{ startedAt: '2026-12-20T08:00:00Z', stoppedAt: '2026-12-20T09:00:00Z' } // after the sprint
		];
		expect(workedSecondsWithin(logs, start, end)).toBe(3 * 3600);
	});

	it('counts a running entry up to now, and every entry when the sprint has no dates', () => {
		const now = new Date('2026-12-16T10:00:00Z');
		expect(workedSecondsWithin([{ startedAt: '2026-12-16T09:30:00Z', stoppedAt: null }], start, end, now)).toBe(1800);
		expect(workedSecondsWithin([{ startedAt: '2020-01-01T00:00:00Z', stoppedAt: '2020-01-01T01:00:00Z' }])).toBe(3600);
	});
});
