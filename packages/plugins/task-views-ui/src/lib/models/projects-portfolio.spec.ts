import {
	buildPortfolio,
	cardOrder,
	filterPortfolio,
	hoursFrom,
	PortfolioProjectInput,
	portfolioKpis,
	portfolioOptions,
	portfolioTimeline,
	projectKind,
	projectState,
	sortPortfolio,
	taskBucket
} from './projects-portfolio';
import { ledgerAccess, LedgerEntry } from './time-ledger';

const NOW = new Date(2026, 11, 17, 10, 0); // Thu 17 Dec 2026, local

const entry = (overrides: Partial<LedgerEntry>): LedgerEntry => ({
	id: Math.random().toString(36),
	employeeId: 'e1',
	projectId: 'pog',
	projectName: null,
	projectColor: null,
	taskId: null,
	taskTitle: null,
	start: new Date(2026, 11, 1, 8),
	end: new Date(2026, 11, 1, 10),
	day: '2026-12-01',
	minutes: 120,
	manual: false,
	running: false,
	billable: false,
	source: null,
	activity: null,
	rate: null,
	currency: null,
	description: null,
	...overrides
});

const member = (id: string, first: string, last: string, isManager = false) => ({
	employeeId: id,
	isManager,
	employee: { id, user: { firstName: first, lastName: last } }
});

const PROJECTS: PortfolioProjectInput[] = [
	{
		id: 'pog',
		name: '188_PILCHOWICE_POG',
		status: 'in-progress',
		startDate: '2025-03-03T00:00:00.000Z',
		endDate: '2026-12-28T12:00:00.000Z',
		budget: 186000,
		budgetType: 'cost',
		organizationContact: { id: 'c1', name: 'Gmina Pilchowice' },
		members: [member('e2', 'Ewa', 'Nowicka'), member('e1', 'Anna', 'Kowalczyk', true)],
		tags: [{ id: 't1', name: 'Śląskie', color: '#f00' }]
	},
	{
		id: 'mpzp',
		name: '193_DOBIEGNIEW_MPZP RADĘCIN',
		status: 'open',
		endDate: '2026-12-01T12:00:00.000Z',
		budget: 480,
		budgetType: 'hours',
		organizationContact: { id: 'c2', name: 'Gmina Dobiegniew' },
		members: [member('e2', 'Ewa', 'Nowicka')]
	},
	{ id: 'int', name: 'Sprawy biurowe', status: 'open', members: [member('e3', 'Jan', 'Rutkowski', true)] },
	{ id: 'old', name: '170_PUCK_SUIKZP ZM. 3', status: 'completed', endDate: '2025-06-30T12:00:00.000Z' },
	{ id: 'arch', name: 'Stary projekt', status: 'open', isArchived: true }
];

const STATUSES = [
	{ id: 's-open', value: 'open', isTodo: true },
	{ id: 's-prog', value: 'in-progress', isInProgress: true },
	{ id: 's-ai', value: 'do-sprawdzenia-ai' },
	{ id: 's-done', value: 'completed', isDone: true },
	{ id: 's-own-done', value: 'odebrane', isDone: true }
];

const TASKS = [
	{ id: '1', projectId: 'pog', status: 'open', organizationSprintId: 'sp' },
	{ id: '2', projectId: 'pog', taskStatusId: 's-prog', organizationSprintId: 'sp' },
	{ id: '3', projectId: 'pog', status: 'do-sprawdzenia-ai' },
	{ id: '4', projectId: 'pog', status: 'Completed', organizationSprintId: 'sp' },
	{ id: '5', projectId: 'pog', status: 'odebrane' },
	{ id: '6', projectId: 'pog', status: 'open', isArchived: true },
	{ id: '7', projectId: 'pog', status: 'open', organizationSprintId: 'old-sprint' },
	{ id: '8', projectId: 'mpzp', status: 'open' },
	{ id: '9', projectId: null, status: 'open', organizationSprintId: 'sp' }
];

const ENTRIES = [
	entry({ employeeId: 'e1', minutes: 120, day: '2026-12-01', rate: 100 }),
	entry({ employeeId: 'e2', minutes: 60, day: '2026-12-16' }),
	entry({ employeeId: 'e2', minutes: 300, day: '2026-11-20' }),
	entry({ employeeId: 'e9', minutes: 30, day: '2026-12-10' }),
	entry({ employeeId: 'e2', projectId: 'mpzp', minutes: 90, day: '2026-12-02' }),
	entry({ employeeId: 'e2', projectId: null, minutes: 600, day: '2026-12-03' })
];

const PEOPLE = [
	{ id: 'e1', name: 'Anna Kowalczyk', rate: 150 },
	{ id: 'e2', name: 'Ewa Nowicka', rate: 90 },
	{ id: 'e9', name: 'Claude AI', rate: null }
];

const build = (money = false) =>
	buildPortfolio({
		projects: PROJECTS,
		tasks: TASKS,
		statuses: STATUSES,
		entries: ENTRIES,
		people: PEOPLE,
		sprintIds: ['sp'],
		now: NOW,
		money,
		currency: 'PLN'
	});
const byId = (money = false) => new Map(build(money).map((project) => [project.id, project]));

describe('the type of a project, from its name', () => {
	it('reads the office’s abbreviations as words of their own', () => {
		expect(projectKind('188_PILCHOWICE_POG')).toBe('POG');
		expect(projectKind('195_KNYSZYN_POG ZM. 1')).toBe('POG');
		expect(projectKind('193_DOBIEGNIEW_MPZP RADĘCIN')).toBe('MPZP');
		expect(projectKind('190_kościerzyna_mpzp centrum')).toBe('MPZP');
		expect(projectKind('170_PUCK_SUIKZP ZM. 3')).toBe('STUDIUM');
		expect(projectKind('Zmiana studium gminy')).toBe('STUDIUM');
	});

	it('takes anything else as internal, also a word that only contains the letters', () => {
		expect(projectKind('Sprawy biurowe')).toBe('internal');
		expect(projectKind('POGODA – serwer')).toBe('internal');
		expect(projectKind('MapMaker – Serwer GARD')).toBe('internal');
		expect(projectKind(null)).toBe('internal');
	});

	it('names a local plan of a gmina with a general plan an MPZP', () => {
		expect(projectKind('POG_MPZP_Centrum')).toBe('MPZP');
	});
});

describe('the state of a project', () => {
	it('is Gauzy’s status, archived when archived, open when unknown', () => {
		expect(projectState({ status: 'in-progress' })).toBe('in-progress');
		expect(projectState({ status: 'completed', isArchived: true })).toBe('archived');
		expect(projectState({ status: 'whatever' })).toBe('open');
		expect(projectState({})).toBe('open');
	});
});

describe('the bucket of a task', () => {
	it('reads the status value, the status record and its flags', () => {
		expect(taskBucket({ status: 'open' }, STATUSES)).toBe('todo');
		expect(taskBucket({ taskStatusId: 's-prog' }, STATUSES)).toBe('progress');
		expect(taskBucket({ status: 'do-sprawdzenia-ai' }, STATUSES)).toBe('review');
		expect(taskBucket({ status: 'Completed' }, STATUSES)).toBe('done');
		expect(taskBucket({ status: 'odebrane' }, STATUSES)).toBe('done');
		expect(taskBucket({ status: 'ready-for-review' })).toBe('review');
		expect(taskBucket({ status: 'blocked' })).toBe('progress');
		expect(taskBucket({})).toBe('todo');
	});
});

describe('the portfolio', () => {
	it('counts each project’s tasks by status and those in a sprint running today', () => {
		const pog = byId().get('pog')!;
		expect(pog.tasks).toEqual({ todo: 2, progress: 1, review: 1, done: 2 });
		expect(pog.open).toBe(4);
		// Tasks 1 and 2 (task 4 is done, task 7 is in another sprint, task 6 is archived).
		expect(pog.inSprint).toBe(2);
		expect(byId().get('mpzp')!.tasks).toEqual({ todo: 1, progress: 0, review: 0, done: 0 });
		expect(byId().get('int')!.open).toBe(0);
	});

	it('sums the hours of each project, this month’s apart, and each person’s, members without time included', () => {
		const pog = byId().get('pog')!;
		expect(pog.minutes).toBe(510);
		expect(pog.monthMinutes).toBe(210);
		expect(pog.hours).toEqual([
			{ id: 'e2', name: 'Ewa Nowicka', minutes: 360, manager: false },
			{ id: 'e1', name: 'Anna Kowalczyk', minutes: 120, manager: true },
			{ id: 'e9', name: 'Claude AI', minutes: 30, manager: false }
		]);
		expect(byId().get('int')!.hours).toEqual([{ id: 'e3', name: 'Jan Rutkowski', minutes: 0, manager: true }]);
	});

	it('puts the managers first in the team', () => {
		const pog = byId().get('pog')!;
		expect(pog.team.map((person) => person.name)).toEqual(['Anna Kowalczyk', 'Ewa Nowicka']);
		expect(pog.managers.map((person) => person.id)).toEqual(['e1']);
	});

	it('reads the type, the client, the dates and the days left', () => {
		const pog = byId().get('pog')!;
		expect(pog.kind).toBe('POG');
		expect(pog.client).toEqual({ id: 'c1', name: 'Gmina Pilchowice' });
		expect(pog.start).toBe('2025-03-03');
		expect(pog.end).toBe('2026-12-28');
		expect(pog.daysLeft).toBe(11);
		expect(pog.overdue).toBe(false);
		const mpzp = byId().get('mpzp')!;
		expect(mpzp.daysLeft).toBe(-16);
		expect(mpzp.overdue).toBe(true);
		const old = byId().get('old')!;
		expect(old.closed).toBe(true);
		expect(old.daysLeft).toBeNull();
		expect(old.overdue).toBe(false);
		expect(byId().get('arch')!.state).toBe('archived');
	});

	it('shows an hour budget to everyone, never a contract value without money', () => {
		const projects = build(false);
		expect(projects.find((project) => project.id === 'mpzp')!.hourBudget).toBe(480);
		expect(projects.find((project) => project.id === 'pog')!.hourBudget).toBeNull();
		for (const project of projects) expect(project.money).toBeUndefined();
		expect(JSON.stringify(projects)).not.toContain('186000');
	});

	it('with money: the contract’s value, the labour cost at the log’s or the person’s rate, the margin', () => {
		const pog = byId(true).get('pog')!;
		// e1: 2 h × 100 (the log's rate); e2: 6 h × 90; Claude AI: no rate.
		expect(pog.money).toEqual({
			value: 186000,
			cost: 200 + 540,
			margin: 186000 - 740,
			used: 0,
			currency: 'PLN'
		});
		expect(byId(true).get('mpzp')!.money).toMatchObject({ value: null, margin: null, used: null, cost: 135 });
	});

	it('who sees money: only a reader who sees the team and edits the people', () => {
		const access = (...permissions: string[]) => ledgerAccess((p) => permissions.includes(p)).money;
		expect(access('CHANGE_SELECTED_EMPLOYEE', 'ORG_EMPLOYEES_EDIT')).toBe(true);
		expect(access('CHANGE_SELECTED_EMPLOYEE')).toBe(false);
		expect(access('ORG_EMPLOYEES_EDIT')).toBe(false);
		expect(access()).toBe(false);
	});
});

describe('the filters', () => {
	const list = build();
	const ids = (projects: { id: string }[]) => projects.map((project) => project.id).sort();

	it('hide the closed and archived projects unless asked', () => {
		expect(ids(filterPortfolio(list, {}))).toEqual(['int', 'mpzp', 'pog']);
		expect(ids(filterPortfolio(list, { showClosed: true }))).toEqual(['arch', 'int', 'mpzp', 'old', 'pog']);
		expect(ids(filterPortfolio(list, { state: 'completed' }))).toEqual(['old']);
	});

	it('filter by type, client, person and words (name, client, people, tags)', () => {
		expect(ids(filterPortfolio(list, { kind: 'MPZP' }))).toEqual(['mpzp']);
		expect(ids(filterPortfolio(list, { kind: 'internal' }))).toEqual(['int']);
		expect(ids(filterPortfolio(list, { clientId: 'c1' }))).toEqual(['pog']);
		expect(ids(filterPortfolio(list, { personId: 'e2' }))).toEqual(['mpzp', 'pog']);
		expect(ids(filterPortfolio(list, { term: 'dobiegniew' }))).toEqual(['mpzp']);
		expect(ids(filterPortfolio(list, { term: 'rutkowski' }))).toEqual(['int']);
		expect(ids(filterPortfolio(list, { term: 'śląskie' }))).toEqual(['pog']);
	});

	it('offer the clients and people of the projects', () => {
		const options = portfolioOptions(list);
		expect(options.clients.map((client) => client.name)).toEqual(['Gmina Dobiegniew', 'Gmina Pilchowice']);
		expect(options.people).toEqual([
			{ id: 'e1', name: 'Anna Kowalczyk', manager: true },
			{ id: 'e2', name: 'Ewa Nowicka', manager: false },
			{ id: 'e3', name: 'Jan Rutkowski', manager: true }
		]);
	});
});

describe('the KPI strip', () => {
	it('counts the active projects, this month’s hours and the open tasks, with no money without access', () => {
		const kpis = portfolioKpis(filterPortfolio(build(), {}));
		expect(kpis).toEqual({
			active: 3,
			client: 2,
			internal: 1,
			monthMinutes: 210 + 90,
			open: 5,
			inSprint: 2,
			overdue: 1
		});
	});

	it('with money, the value of the active contracts and their cost so far', () => {
		const kpis = portfolioKpis(filterPortfolio(build(true), {}), true);
		expect(kpis).toMatchObject({ value: 186000, cost: 740, valued: 1 });
	});
});

describe('the order of the list and of the cards', () => {
	const list = filterPortfolio(build(true), { showClosed: true });

	it('sorts by a column either way, projects without the value last', () => {
		expect(sortPortfolio(list, 'end').map((p) => p.id)).toEqual(['old', 'mpzp', 'pog', 'int', 'arch']);
		expect(sortPortfolio(list, 'end', -1).map((p) => p.id)).toEqual(['pog', 'mpzp', 'old', 'int', 'arch']);
		expect(sortPortfolio(list, 'hours', -1)[0].id).toBe('pog');
		expect(sortPortfolio(list, 'value', -1).map((p) => p.id)).toEqual(['pog', 'old', 'mpzp', 'int', 'arch']);
		expect(sortPortfolio(list, 'manager').map((p) => p.id).slice(0, 2)).toEqual(['pog', 'int']);
	});

	it('puts the open projects first on the cards, the nearest end date first', () => {
		expect(cardOrder(list).map((p) => p.id)).toEqual(['mpzp', 'pog', 'int', 'old', 'arch']);
	});
});

describe('Oś czasu', () => {
	it('draws each dated project between its dates on an axis of whole months, today in view', () => {
		const timeline = portfolioTimeline(filterPortfolio(build(), {}), NOW)!;
		expect(timeline.from).toBe('2025-03-01');
		expect(timeline.to).toBe('2026-12-31');
		expect(timeline.undated.map((p) => p.id)).toEqual(['int']);
		const pog = timeline.rows.find((row) => row.project.id === 'pog')!;
		expect(pog.left).toBeGreaterThan(0);
		expect(pog.left + pog.width).toBeLessThanOrEqual(100);
		// MPZP has only an end date (past): drawn from it to today, its start open.
		const mpzp = timeline.rows.find((row) => row.project.id === 'mpzp')!;
		expect(mpzp.openStart).toBe(true);
		expect(mpzp.left).toBeLessThan(timeline.today!);
		// 22 months: a tick every third month.
		expect(timeline.ticks.every((tick) => tick.month % 3 === 0)).toBe(true);
	});

	it('is nothing without a dated project', () => {
		expect(portfolioTimeline(filterPortfolio(build(), { kind: 'internal' }), NOW)).toBeNull();
	});
});

describe('the period of hours read', () => {
	it('reaches back to the earliest project start, at most three years', () => {
		expect(hoursFrom([], NOW)).toBe('2025-12-01');
		expect(hoursFrom([{ startDate: '2025-03-03T00:00:00.000Z' }], NOW)).toBe('2025-03-03');
		expect(hoursFrom([{ startDate: '2026-11-01' }], NOW)).toBe('2025-12-01');
		expect(hoursFrom([{ startDate: '2019-01-01' }], NOW)).toBe('2023-12-01');
	});
});
