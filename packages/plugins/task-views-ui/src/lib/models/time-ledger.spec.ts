import {
	apiRange,
	bySprint,
	costOf,
	dayKey,
	dayTimeline,
	entriesOfLogs,
	entryOfLog,
	filterEntries,
	formatMinutes,
	formatMoney,
	hoursByPerson,
	hoursByProject,
	ledgerAccess,
	ledgerAlerts,
	ledgerCsv,
	ledgerKpis,
	LedgerPerson,
	LedgerTimeLog,
	periodRange,
	personDayGrid,
	projectBudgets,
	shiftAnchor,
	shiftCustom,
	taskDayGrid,
	workingNow
} from './time-ledger';

/** A local time on a day of December 2026. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

function log(partial: Partial<LedgerTimeLog> & { day: number; from: number; hours: number }): LedgerTimeLog {
	const { day, from, hours, ...rest } = partial;
	const start = at(day, from);
	return {
		id: `${rest.employeeId ?? 'e1'}-${day}-${from}`,
		employeeId: 'e1',
		projectId: 'p1',
		project: { id: 'p1', name: 'Pilchowice' },
		startedAt: start.toISOString(),
		stoppedAt: new Date(start.getTime() + hours * 3600_000).toISOString(),
		duration: hours * 3600,
		logType: 'TRACKED',
		source: 'DESKTOP',
		...rest
	};
}

const PEOPLE: LedgerPerson[] = [
	{ id: 'e1', name: 'Anna Kowalska', rate: 100, currency: 'PLN' },
	{ id: 'e2', name: 'Piotr Nowak', rate: 80, currency: 'PLN' },
	{ id: 'e3', name: 'Zofia Brak', rate: 50, currency: 'PLN' }
];

describe('time ledger: periods', () => {
	const thursday = at(17, 12);

	it('a week runs Monday to Sunday', () => {
		const range = periodRange('week', thursday);
		expect(range.from).toBe('2026-12-14');
		expect(range.to).toBe('2026-12-20');
		expect(range.days).toHaveLength(7);
	});

	it('a month has all its days, a day only itself', () => {
		expect(periodRange('month', thursday).days).toHaveLength(31);
		expect(periodRange('day', thursday).days).toEqual(['2026-12-17']);
	});

	it('a sprint takes its dates, a custom range is put in order', () => {
		const sprint = { startDate: at(14, 0), endDate: at(18, 0) };
		expect(periodRange('sprint', thursday, { sprint }).days).toEqual([
			'2026-12-14',
			'2026-12-15',
			'2026-12-16',
			'2026-12-17',
			'2026-12-18'
		]);
		const custom = periodRange('custom', thursday, { custom: { from: '2026-12-10', to: '2026-12-08' } });
		expect([custom.from, custom.to]).toEqual(['2026-12-08', '2026-12-10']);
	});

	it('moves by a period, and a custom range by its length', () => {
		expect(dayKey(shiftAnchor('week', thursday, -1))).toBe('2026-12-10');
		expect(dayKey(shiftAnchor('month', thursday, 1))).toBe('2027-01-01');
		expect(dayKey(shiftAnchor('day', thursday, 1))).toBe('2026-12-18');
		expect(shiftCustom({ from: '2026-12-01', to: '2026-12-03' }, 1)).toEqual({ from: '2026-12-04', to: '2026-12-06' });
	});

	it('asks the API from the first midnight to the midnight after the last day', () => {
		const range = apiRange({ from: '2026-12-14', to: '2026-12-20' });
		expect(new Date(range.startDate).getTime()).toBe(at(14, 0).getTime());
		expect(new Date(range.endDate).getTime()).toBe(at(21, 0).getTime());
	});
});

describe('time ledger: entries', () => {
	it('reads a log: minutes, day, activity of its slots, the stored rate', () => {
		const entry = entryOfLog(
			log({
				day: 15,
				from: 8,
				hours: 2,
				billRateValue: '95.50',
				timeSlots: [
					{ duration: 600, overall: 300 },
					{ duration: 600, overall: 600 }
				]
			})
		)!;
		expect(entry.minutes).toBe(120);
		expect(entry.day).toBe('2026-12-15');
		expect(entry.activity).toBe(75);
		expect(entry.rate).toBe(95.5);
		expect(entry.manual).toBe(false);
	});

	it('a running log lasts until now; a break is no work; a manual one has no activity', () => {
		const now = at(17, 13, 30);
		const running = entryOfLog(log({ day: 17, from: 8, hours: 0, isRunning: true, stoppedAt: null }), now)!;
		expect(running.running).toBe(true);
		expect(running.minutes).toBe(5 * 60 + 30);
		expect(entryOfLog(log({ day: 17, from: 8, hours: 1, logType: 'BREAK' }))).toBeNull();
		const manual = entryOfLog(log({ day: 17, from: 8, hours: 1, logType: 'MANUAL', timeSlots: [{ duration: 600, overall: 600 }] }))!;
		expect(manual.manual).toBe(true);
		expect(manual.activity).toBeNull();
	});

	it('filters by days, people and project', () => {
		const entries = entriesOfLogs([
			log({ day: 14, from: 8, hours: 1 }),
			log({ day: 15, from: 8, hours: 1, employeeId: 'e2' }),
			log({ day: 15, from: 10, hours: 1, projectId: 'p2', project: { id: 'p2', name: 'Krokowa' } })
		]);
		expect(filterEntries(entries, { days: ['2026-12-15'] })).toHaveLength(2);
		expect(filterEntries(entries, { employeeIds: ['e2'] })).toHaveLength(1);
		expect(filterEntries(entries, { projectId: 'p2' })).toHaveLength(1);
	});
});

describe('time ledger: aggregation', () => {
	const days = periodRange('week', at(17, 12)).days;
	const entries = entriesOfLogs([
		log({ day: 14, from: 8, hours: 9, taskId: 't1', task: { id: 't1', title: 'Rysunek' } }),
		log({ day: 15, from: 8, hours: 2, taskId: 't1', task: { id: 't1', title: 'Rysunek' } }),
		log({ day: 15, from: 11, hours: 1, logType: 'MANUAL' }),
		log({ day: 15, from: 8, hours: 4, employeeId: 'e2', projectId: 'p2', project: { id: 'p2', name: 'Krokowa' }, isBillable: true })
	]);

	it('people × days: cells, row and day totals, a row for everyone given', () => {
		const grid = personDayGrid(entries, PEOPLE, days);
		expect(grid.rows.map((row) => row.person.id)).toEqual(['e1', 'e2', 'e3']);
		expect(grid.rows[0].cells.slice(0, 2)).toEqual([540, 180]);
		expect(grid.rows[0].total).toBe(720);
		expect(grid.rows[2].total).toBe(0);
		expect(grid.dayTotals.slice(0, 2)).toEqual([540, 420]);
		expect(grid.total).toBe(960);
	});

	it('one person: project and task × days', () => {
		const grid = taskDayGrid(filterEntries(entries, { employeeIds: ['e1'] }), days);
		expect(grid.rows).toHaveLength(2);
		const rysunek = grid.rows.find((row) => row.taskId === 't1')!;
		expect(rysunek.total).toBe(660);
		expect(grid.total).toBe(720);
	});

	it('KPIs: hours, overtime over 8 h a day, time on tasks, manual and billable time', () => {
		const kpis = ledgerKpis(entries);
		expect(kpis.minutes).toBe(960);
		expect(kpis.people).toBe(2);
		expect(kpis.days).toBe(2);
		expect(kpis.overtime).toBe(60);
		expect(kpis.taskedPercent).toBe(69);
		expect(kpis.manual).toBe(60);
		expect(kpis.manualCount).toBe(1);
		expect(kpis.billable).toBe(240);
	});

	it('reports: hours by project and by person (split by project), by sprint', () => {
		expect(hoursByProject(entries).map((bar) => [bar.id, bar.minutes])).toEqual([
			['p1', 720],
			['p2', 240]
		]);
		const people = hoursByPerson(entries, PEOPLE);
		expect(people[0].name).toBe('Anna Kowalska');
		expect(people[0].segments).toEqual([{ id: 'p1', name: 'Pilchowice', minutes: 720 }]);
		const sprints = bySprint(entries, [{ id: 's1', name: 'Sprint 51', startDate: at(15, 0), endDate: at(18, 0) }]);
		expect(sprints[0].minutes).toBe(420);
	});
});

describe('time ledger: money', () => {
	const entries = entriesOfLogs([
		log({ day: 15, from: 8, hours: 2 }),
		log({ day: 15, from: 8, hours: 3, employeeId: 'e2', billRateValue: 90 })
	]);

	it('a cost is hours × the rate the log stores, else the person’s rate', () => {
		expect(costOf(entries[0], PEOPLE[0])).toBe(200);
		expect(costOf(entries[1], PEOPLE[1])).toBe(270);
		expect(costOf(entries[0], { id: 'e1', name: 'x' })).toBe(0);
	});

	it('only a reader who sees the team and edits the rates sees money', () => {
		const has = (granted: string[]) => (permission: string) => granted.includes(permission);
		expect(ledgerAccess(has([]))).toEqual({ team: false, money: false, approve: false });
		expect(ledgerAccess(has(['ORG_EMPLOYEES_EDIT', 'CAN_APPROVE_TIMESHEET']))).toEqual({
			team: false,
			money: false,
			approve: false
		});
		expect(ledgerAccess(has(['CHANGE_SELECTED_EMPLOYEE']))).toEqual({ team: true, money: false, approve: false });
		expect(
			ledgerAccess(has(['CHANGE_SELECTED_EMPLOYEE', 'ORG_EMPLOYEES_EDIT', 'CAN_APPROVE_TIMESHEET']))
		).toEqual({ team: true, money: true, approve: true });
	});

	it('without money no figure carries an amount: no cost, no rate, no „zł” anywhere', () => {
		const days = ['2026-12-15'];
		const figures = {
			grid: personDayGrid(entries, PEOPLE, days, false),
			tasks: taskDayGrid(entries, days, PEOPLE[0], false),
			kpis: ledgerKpis(entries, PEOPLE, false),
			projects: hoursByProject(entries, false, PEOPLE),
			people: hoursByPerson(entries, PEOPLE, false).map((bar) => ({ ...bar })),
			sprints: bySprint(entries, [{ id: 's', startDate: at(14, 0), endDate: at(18, 0) }], PEOPLE, false),
			budgets: projectBudgets(
				[
					{ project: { id: 'p1', name: 'A' }, budgetType: 'cost', budget: 1000, spent: 1200 },
					{ project: { id: 'p2', name: 'B' }, budgetType: 'hours', budget: 100, spent: 50 }
				],
				false
			),
			csv: ledgerCsv(personDayGrid(entries, PEOPLE, days, false), false)
		};
		const text = JSON.stringify(figures);
		expect(text).not.toMatch(/zł|"cost"|"rate"|"margin"|Koszt|Stawka/);
		expect(figures.budgets.contracts).toEqual([]);
		expect(figures.budgets.hours).toHaveLength(1);
		// The people given carry their rates; the grid rows refer to them, so the CSV is what leaves the page.
		expect(figures.csv.split('\n')[0]).toBe('Osoba;2026-12-15;Suma h');
	});

	it('with money: costs per person, per project, in the KPIs, in the CSV; a negative margin stays negative', () => {
		const days = ['2026-12-15'];
		const grid = personDayGrid(entries, PEOPLE, days, true);
		expect(grid.cost).toBe(470);
		expect(ledgerKpis(entries, PEOPLE, true).cost).toBe(470);
		expect(hoursByProject(entries, true, PEOPLE)[0].cost).toBe(470);
		expect(ledgerCsv(grid, true).split('\n')[0]).toBe('Osoba;2026-12-15;Suma h;Stawka;Koszt');
		const budgets = projectBudgets([{ project: { id: 'p1', name: 'A' }, budgetType: 'cost', budget: 1000, spent: 1200 }], true);
		expect(budgets.contracts[0].margin).toBe(-200);
		expect(formatMoney(budgets.contracts[0].margin!)).toBe('−200\u00a0zł');
		expect(formatMoney(120000)).toBe('120\u00a0000\u00a0zł');
		expect(formatMoney(15, 'EUR')).toBe('15\u00a0EUR');
	});
});

describe('time ledger: day timeline', () => {
	it('blocks, gaps of 10 minutes or more, activity of the slots', () => {
		const entries = entriesOfLogs([
			log({ day: 16, from: 8, hours: 2 }),
			log({ day: 16, from: 11, hours: 1, logType: 'MANUAL' })
		]);
		const slots = [
			{ startedAt: at(16, 8).toISOString(), duration: 600, overall: 600 },
			{ startedAt: at(16, 8, 10).toISOString(), duration: 600, overall: 0 }
		];
		const day = dayTimeline(entries, slots);
		expect(day.blocks.map((b) => [b.from, b.to])).toEqual([
			[480, 600],
			[660, 720]
		]);
		expect(day.gaps).toEqual([{ from: 600, to: 660 }]);
		expect(day.total).toBe(180);
		expect(day.breaks).toBe(60);
		expect(day.manual).toBe(60);
		expect(day.activityAverage).toBe(50);
		expect([day.axisStart, day.axisEnd]).toEqual([420, 1080]);
	});
});

describe('time ledger: alerts', () => {
	const now = at(17, 13, 42); // Thursday

	it('missing entries on the last working days (today only after 10:00)', () => {
		const entries = entriesOfLogs([log({ day: 15, from: 8, hours: 8 })], now);
		const alerts = ledgerAlerts(entries, PEOPLE, now);
		expect(alerts).toEqual([
			expect.objectContaining({ kind: 'missing', employeeId: 'e1', days: ['2026-12-16', '2026-12-17'] })
		]);
		expect(ledgerAlerts(entries, PEOPLE, at(17, 8))[0].days).toEqual(['2026-12-16']);
	});

	it('a day over 10 h this week and a timer running over 10 h', () => {
		const entries = entriesOfLogs(
			[
				log({ day: 15, from: 8, hours: 11 }),
				log({ day: 16, from: 8, hours: 8 }),
				log({ day: 17, from: 2, hours: 0, isRunning: true, stoppedAt: null })
			],
			now
		);
		const long = ledgerAlerts(entries, PEOPLE, now).filter((alert) => alert.kind === 'long');
		expect(long.map((alert) => alert.days[0])).toEqual(['2026-12-15', '2026-12-17']);
	});

	it('low activity this week, with at least an hour of tracked time', () => {
		const low = (minutes: number) =>
			entriesOfLogs(
				[
					log({ day: 15, from: 8, hours: 8 }),
					log({ day: 16, from: 8, hours: 8 }),
					log({ day: 17, from: 8, hours: minutes / 60, timeSlots: [{ duration: 600, overall: 60 }] })
				],
				now
			);
		expect(ledgerAlerts(low(120), PEOPLE, now)).toEqual([
			expect.objectContaining({ kind: 'low-activity', percent: 10 })
		]);
		expect(ledgerAlerts(low(30), PEOPLE, now)).toEqual([]);
	});

	it('who works now: the running entries', () => {
		const entries = entriesOfLogs(
			[log({ day: 17, from: 8, hours: 1 }), log({ day: 17, from: 9, hours: 0, isRunning: true, employeeId: 'e2' })],
			now
		);
		expect(workingNow(entries).map((entry) => entry.employeeId)).toEqual(['e2']);
	});
});

describe('time ledger: formatting', () => {
	it('minutes as H:MM', () => {
		expect(formatMinutes(0)).toBe('0:00');
		expect(formatMinutes(485.4)).toBe('8:05');
	});
});
