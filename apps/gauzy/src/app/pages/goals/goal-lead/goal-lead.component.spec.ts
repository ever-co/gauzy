import { PermissionsEnum } from '@gauzy/contracts';
import { GoalLeadComponent } from './goal-lead.component';

/** Only the keyboard's wait for the reads is exercised, on a bare instance: no template or DI is needed. */
describe('GoalLeadComponent — a key pressed before the card is ready', () => {
	let component: any;
	let trigger: HTMLElement;
	let answer: (logs: unknown[]) => void;

	const press = (key: string) => trigger.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));

	beforeEach(() => {
		component = Object.create(GoalLeadComponent.prototype);
		Object.assign(component, {
			lead: { id: 'lead' },
			store: { selectedOrganization: { id: 'org', tenantId: 'tenant' }, hasPermission: () => true },
			timeZoneService: { currentTimeZone: 'UTC' },
			asked: null,
			ready: false,
			wanted: true,
			pendingTrigger: null,
			cardId: 'card',
			cdr: { detectChanges: jest.fn() },
			popover: { show: jest.fn(), hide: jest.fn() },
			cardKeyboard: { onTriggerKeydown: jest.fn() },
			buildPerson: jest.fn(),
			readLogs: () => new Promise((resolve) => (answer = resolve)),
			readTeams: () => Promise.resolve([])
		});
		trigger = document.createElement('span');
		trigger.tabIndex = 0;
		trigger.addEventListener('keydown', (event) => component.onTriggerKeydown(event, component.popover));
		document.body.appendChild(trigger);
		trigger.focus();
	});

	afterEach(() => trigger.remove());

	it.each(['Enter', ' ', 'ArrowDown'])('goes into the card once it is ready (%p)', async (key) => {
		const load = component.load();
		press(key);
		expect(component.cardKeyboard.onTriggerKeydown).not.toHaveBeenCalled();

		answer([]);
		await load;

		expect(component.cardKeyboard.onTriggerKeydown).toHaveBeenCalledTimes(1);
		expect(component.pendingTrigger).toBeNull();
	});

	it('only shows the card when no key was pressed', async () => {
		const load = component.load();
		answer([]);
		await load;

		expect(component.cardKeyboard.onTriggerKeydown).not.toHaveBeenCalled();
		expect(component.popover.show).toHaveBeenCalledTimes(1);
	});

	it('leaves the focus alone when it has moved on', async () => {
		const load = component.load();
		press('Enter');
		trigger.blur();
		answer([]);
		await load;

		expect(component.cardKeyboard.onTriggerKeydown).not.toHaveBeenCalled();
	});

	it('forgets the key when the lead is replaced or the component destroyed', () => {
		press('Enter');
		component.lead = null;
		component.ngOnChanges({ lead: { previousValue: { id: 'lead' } } });
		expect(component.pendingTrigger).toBeNull();

		press('Enter');
		expect(component.pendingTrigger).toBe(trigger);
		component.ngOnDestroy();
		expect(component.pendingTrigger).toBeNull();
	});

	it('goes in at once when the card is ready', () => {
		component.ready = true;
		press('Enter');
		expect(component.cardKeyboard.onTriggerKeydown).toHaveBeenCalledTimes(1);
	});
});

describe('GoalLeadComponent — a read reused within the minute', () => {
	let component: any;
	/** What `Date.now`, and so `moment()`, answers. */
	let now: number;

	/** The organization, time zone and first moment of the day of each time-log read. */
	const reads = (): string[][] =>
		component.readLogs.mock.calls.map(([, organizationId, , timeZone, day]: any[]) => [
			organizationId,
			timeZone,
			day.startDate
		]);

	beforeEach(() => {
		// Half a minute before midnight, in the machine's own zone, where `moment()` starts the day.
		now = new Date(2026, 11, 1, 23, 59, 30).getTime();
		jest.spyOn(Date, 'now').mockImplementation(() => now);
		component = Object.create(GoalLeadComponent.prototype);
		Object.assign(component, {
			lead: { id: 'lead' },
			store: { selectedOrganization: { id: 'org', tenantId: 'tenant' }, hasPermission: () => true },
			timeZoneService: { currentTimeZone: 'UTC' },
			asked: null,
			ready: false,
			wanted: false,
			pendingTrigger: null,
			cdr: { detectChanges: jest.fn() },
			popover: { show: jest.fn(), hide: jest.fn() },
			buildPerson: jest.fn(),
			readLogs: jest.fn(async () => []),
			readTeams: jest.fn(async () => [])
		});
	});

	afterEach(() => jest.restoreAllMocks());

	it('is reused for the same lead, organization, time zone and day, for a minute', async () => {
		// At midday, so only the minute runs out: the day stays the same.
		now = new Date(2026, 11, 1, 12, 0, 0).getTime();
		const first = now;
		await component.load();
		now = first + 59_999;
		await component.load();
		expect(component.readLogs).toHaveBeenCalledTimes(1);

		now = first + 60_000;
		await component.load();
		expect(component.readLogs).toHaveBeenCalledTimes(2);
		expect(reads().map(([, , startDate]) => startDate)).toEqual(['2026-12-01 00:00:00', '2026-12-01 00:00:00']);
	});

	it('drops the card of the old organization while the new one is read, and shows the new one', async () => {
		await component.load();
		expect(component.ready).toBe(true);
		let answer: (logs: unknown[]) => void = () => undefined;
		component.readLogs.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));

		component.store.selectedOrganization = { id: 'other', tenantId: 'tenant' };
		const loading = component.load();

		expect(component.ready).toBe(false);
		expect(component.reads).toEqual({ logs: null, teams: [] });
		expect(component.popover.hide).toHaveBeenCalledTimes(1);

		answer(['log']);
		await loading;
		expect(component.ready).toBe(true);
		expect(component.reads.logs).toEqual(['log']);
	});

	it('keeps the card while the same read is only renewed', async () => {
		now = new Date(2026, 11, 1, 12, 0, 0).getTime();
		await component.load();
		now += 60_000;
		component.readLogs.mockImplementationOnce(() => new Promise(() => undefined));
		component.load();

		expect(component.ready).toBe(true);
		expect(component.popover.hide).not.toHaveBeenCalled();
	});

	it('is not reused once another organization or time zone is picked', async () => {
		await component.load();
		component.store.selectedOrganization = { id: 'other', tenantId: 'tenant' };
		await component.load();
		component.timeZoneService.currentTimeZone = 'Asia/Tokyo';
		await component.load();

		expect(reads().map(([organizationId, timeZone]) => [organizationId, timeZone])).toEqual([
			['org', 'UTC'],
			['other', 'UTC'],
			['other', 'Asia/Tokyo']
		]);
	});

	it('is not reused past midnight', async () => {
		await component.load();
		now += 40_000;
		await component.load();

		expect(reads().map(([, , startDate]) => startDate)).toEqual(['2026-12-01 00:00:00', '2026-12-02 00:00:00']);
	});
});

describe('GoalLeadComponent — whose time may be read', () => {
	const CALLER = 'caller';
	const lead = { id: 'lead', user: { name: 'Lead' } };
	const leadLog = { employeeId: 'lead', duration: 3600, timeSlots: [] };
	const callerLog = { employeeId: CALLER, duration: 7200, timeSlots: [] };
	const member = (employeeId: string, values: object = {}) => ({ employeeId, ...values });
	const team = (...members: object[]) => ({ id: 'team', name: 'Team', members });

	/**
	 * Reads the lead's card for a caller, against a time-log read that answers as the server does: the lead's logs
	 * where the caller may read them, else the caller's own.
	 */
	const read = async (options: {
		employeeId?: string;
		permissions?: PermissionsEnum[];
		teams?: object[] | null;
		answered?: object[];
	}) => {
		const { employeeId = CALLER, permissions = [], teams = [], answered = [callerLog] } = options;
		const readTeams = async () => {
			if (!teams) {
				throw new Error('403');
			}
			return { items: teams };
		};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(GoalLeadComponent.prototype);
		Object.assign(component, {
			lead,
			store: {
				selectedOrganization: { id: 'org', tenantId: 'tenant' },
				user: { employeeId },
				hasPermission: (permission: PermissionsEnum) =>
					[PermissionsEnum.ORG_EMPLOYEES_VIEW, ...permissions].includes(permission)
			},
			timeZoneService: { currentTimeZone: 'UTC' },
			timesheetService: { getTimeLogs: jest.fn(async () => answered) },
			organizationTeamsService: { getAll: jest.fn(readTeams) },
			cdr: { detectChanges: jest.fn() },
			asked: null,
			ready: false,
			wanted: false,
			pendingTrigger: null
		});
		await component.load();
		return component;
	};

	it('asks for no logs, and shows no day, for a caller who may not read them', async () => {
		const component = await read({ teams: [team(member(CALLER), member('lead'))] });

		expect(component.timesheetService.getTimeLogs).not.toHaveBeenCalled();
		expect(component.person.day).toBeNull();
		// The rest of the card is read as before.
		expect(component.person.teamName).toBe('Team');
		expect(component.ready).toBe(true);
	});

	it('is ready without a day when the teams cannot be read either', async () => {
		const component = await read({ teams: null });

		expect(component.timesheetService.getTimeLogs).not.toHaveBeenCalled();
		expect(component.person).toMatchObject({ name: 'Lead', day: null, teamName: null });
		expect(component.ready).toBe(true);
	});

	it.each([
		['the lead themself', { employeeId: 'lead' }],
		['a caller who may read every employee', { permissions: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE] }],
		[
			'a manager of a team the lead is on',
			{ teams: [team(member(CALLER, { isManager: true, isActive: true }), member('lead', { isActive: true }))] }
		]
	])('shows the day to %s', async (_, caller) => {
		const component = await read({ ...caller, answered: [leadLog] });

		expect(component.timesheetService.getTimeLogs).toHaveBeenCalledTimes(1);
		expect(component.person.day.duration).toBe(3600);
	});

	it('shows a day without time to those who may read it', async () => {
		const component = await read({ permissions: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE], answered: [] });

		expect(component.person.day.duration).toBe(0);
	});
});
