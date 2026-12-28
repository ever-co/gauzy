import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { Observable, of, Subject, throwError } from 'rxjs';
import {
	HubstaffAuthorizationState,
	HubstaffErrorCode,
	HubstaffSyncMode,
	IHubstaffOrganization,
	IHubstaffRun,
	IHubstaffSyncState
} from '@gauzy/contracts';
import { HubstaffService } from '@gauzy/ui-core/core';
import { HubstaffRunStartDialogComponent } from './run-start-dialog.component';

const CONNECTION = '11111111-1111-4111-8111-111111111111';
const RUN = { id: 'run-1', status: 'PENDING' } as IHubstaffRun;

const organization = (id: number, name: string) => ({ id, name }) as unknown as IHubstaffOrganization;
const ONE = [organization(3, 'Studio')];
const TWO = [organization(3, 'Studio'), organization(4, 'Workshop')];

const stateOf = (over: Partial<IHubstaffSyncState> = {}): IHubstaffSyncState =>
	({
		integrationId: CONNECTION,
		syncMode: HubstaffSyncMode.RANGE,
		updateMarginHours: 48,
		fullRunEveryDays: 7,
		authorizationState: HubstaffAuthorizationState.OK,
		...over
	}) as IHubstaffSyncState;

const CONTINUES = stateOf({
	syncMode: HubstaffSyncMode.CHANGES,
	timeWatermark: new Date('2026-03-10T12:00:00Z'),
	hubstaffOrganizationId: '3'
});

const refusal = (status: number, error: unknown = {}) => new HttpErrorResponse({ status, error });

describe('HubstaffRunStartDialogComponent', () => {
	let fixture: ComponentFixture<HubstaffRunStartDialogComponent>;
	let component: HubstaffRunStartDialogComponent;
	let startRun: jest.Mock;
	let close: jest.Mock;
	let keys: number;

	/** Opens the dialog as the page does: its fields are set before it is rendered. */
	function open(context: { organizations?: IHubstaffOrganization[]; syncState?: IHubstaffSyncState | null } = {}) {
		fixture = TestBed.createComponent(HubstaffRunStartDialogComponent);
		component = fixture.componentInstance;
		Object.assign(component, { integrationId: CONNECTION, organizations: ONE, syncState: stateOf(), ...context });
		fixture.detectChanges();
	}

	const query = <T extends HTMLElement>(name: string) =>
		(fixture.nativeElement as HTMLElement).querySelector<T>(`[data-test="${name}"]`);

	function setDays(start: string, end: string) {
		for (const [name, value] of [
			['start', start],
			['end', end]
		]) {
			const input = query<HTMLInputElement>(name) as HTMLInputElement;
			input.value = value;
			input.dispatchEvent(new Event('input'));
			input.dispatchEvent(new Event('blur'));
		}
		fixture.detectChanges();
	}

	function submit() {
		(query<HTMLButtonElement>('submit') as HTMLButtonElement).click();
		fixture.detectChanges();
	}

	beforeEach(() => {
		keys = 0;
		startRun = jest.fn((): Observable<IHubstaffRun> => of(RUN));
		close = jest.fn();
		TestBed.configureTestingModule({
			imports: [HubstaffRunStartDialogComponent],
			providers: [
				{ provide: HubstaffService, useValue: { startRun, newRunKey: () => `key-${++keys}` } },
				{ provide: NbDialogRef, useValue: { close } }
			]
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
		jest.useRealTimers();
	});

	it('starts the chosen range with a key, and closes with the run', () => {
		open();
		setDays('2026-03-01', '2026-03-31');

		submit();

		expect(startRun).toHaveBeenCalledTimes(1);
		expect(startRun).toHaveBeenCalledWith(
			CONNECTION,
			{ hubstaffOrganizationId: '3', start: '2026-03-01', end: '2026-03-31' },
			'key-1'
		);
		expect(close).toHaveBeenCalledWith({ run: RUN, alreadyRunning: false });
	});

	it.each([
		['the same', 10],
		['the next', 11],
		['the previous', 9]
	])('offers the last seven days, as the server counts them, to a reader whose day is %s', (_what, localDate) => {
		jest.useFakeTimers({ now: new Date('2026-03-10T12:00:00Z') });
		jest.spyOn(Date.prototype, 'getDate').mockReturnValue(localDate);

		open();

		expect(component.form.getRawValue()).toMatchObject({ start: '2026-03-04', end: '2026-03-10' });
		expect(query('end')?.getAttribute('max')).toBe('2026-03-10');
	});

	it('says that every run is a full one where the connection reads everything in the range', () => {
		open();

		expect(component.form.controls.full.disabled).toBe(true);
		expect(component.form.controls.full.value).toBe(true);
	});

	it.each([
		['no last day', '2026-03-01', '', 'REQUIRED'],
		['no day at all', '', '', 'REQUIRED'],
		['a last day before the first', '2026-03-02', '2026-03-01', 'ORDER'],
		['93 days', '2026-01-01', '2026-04-03', 'TOO_LONG']
	])('refuses %s without asking the server', (_what, start, end, error) => {
		open();
		setDays(start, end);

		submit();

		expect(startRun).not.toHaveBeenCalled();
		expect(component.rangeError).toBe(error);
		expect(query('range-error')?.textContent).toContain(`RANGE.${error}`);
		expect(query('start')?.getAttribute('aria-invalid')).toBe('true');
	});

	it('starts a run of 92 days, the longest there is, and one of a single day', () => {
		open();
		setDays('2026-01-01', '2026-04-02');
		submit();
		setDays('2026-04-02', '2026-04-02');
		submit();

		expect(startRun).toHaveBeenCalledTimes(2);
	});

	it('goes on from the last run without days, where one succeeded', () => {
		open({ syncState: CONTINUES });

		expect(component.form.getRawValue()).toMatchObject({ start: '', end: '', full: false });
		submit();

		expect(startRun).toHaveBeenCalledWith(CONNECTION, { hubstaffOrganizationId: '3' }, 'key-1');
	});

	it.each([
		['a run of days gone by, whose reading stopped at the start of the next day', '2026-04-01T00:00:00Z', 31, 2],
		['a run that read up to the moment it started', '2026-04-10T15:00:00Z', 10, 3]
	])('names the last day read by %s', (_what, timeWatermark, day, month) => {
		// The server answers JSON: its dates come as texts
		open({ syncState: { ...CONTINUES, timeWatermark: timeWatermark as unknown as Date } });

		expect([component.lastDayRead?.getDate(), component.lastDayRead?.getMonth()]).toEqual([day, month]);
	});

	it('does not say that every run is full while the options of the connection are not known', () => {
		open({ syncState: null });

		expect(component.alwaysFull).toBe(false);
		expect(component.form.controls.full.enabled).toBe(true);
		expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('ALWAYS_FULL');
		component.form.controls.full.setValue(true);
		setDays('2026-03-01', '2026-03-31');
		submit();

		expect(startRun).toHaveBeenCalledWith(
			CONNECTION,
			{ hubstaffOrganizationId: '3', start: '2026-03-01', end: '2026-03-31', full: true },
			'key-1'
		);
	});

	it('asks for a full run of the connection that reads changes when the person wants one', () => {
		open({ syncState: CONTINUES });
		component.form.controls.full.setValue(true);

		submit();

		expect(startRun).toHaveBeenCalledWith(CONNECTION, { hubstaffOrganizationId: '3', full: true }, 'key-1');
	});

	it('refuses one day alone, also where both may be left out', () => {
		open({ syncState: CONTINUES });
		setDays('2026-03-01', '');

		submit();

		expect(startRun).not.toHaveBeenCalled();
		expect(component.rangeError).toBe('REQUIRED');
	});

	it('needs the days of the first run, and of another Hubstaff organization than the last run read', () => {
		open({ syncState: stateOf({ syncMode: HubstaffSyncMode.CHANGES }) });
		expect(component.lastDayRead).toBeNull();
		expect(component.form.value.start).not.toBe('');

		open({ organizations: TWO, syncState: CONTINUES });
		expect(component.form.value).toMatchObject({ hubstaffOrganizationId: '3', start: '' });
		component.form.controls.hubstaffOrganizationId.setValue('4');
		expect(component.lastDayRead).toBeNull();
		expect(component.form.value.start).not.toBe('');
	});

	it('leaves the choice among several organizations to the person, and starts nothing before it is made', () => {
		open({ organizations: TWO });

		submit();

		expect(startRun).not.toHaveBeenCalled();
		expect(query('organization-error')).not.toBeNull();
	});

	it('closes with the live run when the connection already has one', () => {
		const live = { id: 'run-0', status: 'RUNNING' } as IHubstaffRun;
		startRun.mockReturnValue(
			throwError(() => refusal(409, { code: HubstaffErrorCode.SYNC_IN_PROGRESS, message: 'busy', run: live }))
		);
		open();

		submit();

		expect(close).toHaveBeenCalledWith({ run: live, alreadyRunning: true });
		expect(query('refusal')).toBeNull();
	});

	it('stays open and says why when the server refuses the start', () => {
		startRun.mockReturnValue(throwError(() => refusal(400, { message: ['start must be a date'] })));
		open();

		submit();

		expect(close).not.toHaveBeenCalled();
		expect(query('refusal')?.getAttribute('role')).toBe('alert');
		expect(query('refusal')?.textContent).toContain('start must be a date');
		expect((query<HTMLButtonElement>('submit') as HTMLButtonElement).disabled).toBe(false);
	});

	it('sends the same start again with its key after a lost answer', () => {
		startRun.mockReturnValueOnce(throwError(() => refusal(0)));
		startRun.mockReturnValueOnce(throwError(() => refusal(504)));
		startRun.mockReturnValueOnce(throwError(() => refusal(409, { code: 'IDEMPOTENCY_IN_PROGRESS' })));
		open();

		for (let attempt = 0; attempt < 4; attempt++) {
			submit();
		}

		expect(startRun.mock.calls.map(([, , key]) => key)).toEqual(['key-1', 'key-1', 'key-1', 'key-1']);
		expect(close).toHaveBeenCalledWith({ run: RUN, alreadyRunning: false });
	});

	it('takes a new key after a refusal, and for other values', () => {
		startRun.mockReturnValueOnce(throwError(() => refusal(403)));
		startRun.mockReturnValueOnce(throwError(() => refusal(0)));
		open();

		submit();
		submit();
		setDays('2026-03-01', '2026-03-02');
		submit();

		expect(startRun.mock.calls.map(([, , key]) => key)).toEqual(['key-1', 'key-2', 'key-3']);
	});

	it('sends one start at a time', () => {
		const answer = new Subject<IHubstaffRun>();
		startRun.mockReturnValue(answer);
		open();

		submit();
		component.submit();

		expect(startRun).toHaveBeenCalledTimes(1);
		expect((query<HTMLButtonElement>('submit') as HTMLButtonElement).disabled).toBe(true);
	});

	it('knows whether the server may have started a run nobody was told of', () => {
		const answer = new Subject<IHubstaffRun>();
		startRun.mockReturnValueOnce(answer).mockReturnValueOnce(throwError(() => refusal(400)));
		open();
		expect(component.mayHaveStarted).toBe(false);

		submit();
		expect(component.mayHaveStarted).toBe(true);
		answer.error(refusal(504));
		fixture.detectChanges();
		expect(component.mayHaveStarted).toBe(true);

		submit();
		expect(component.mayHaveStarted).toBe(false);
	});

	it('still knows of a start that was not answered when another one is refused', () => {
		startRun
			.mockReturnValueOnce(throwError(() => refusal(504)))
			.mockReturnValueOnce(throwError(() => refusal(403)));
		open();
		submit();

		setDays('2026-03-01', '2026-03-31');
		submit();

		expect(startRun.mock.calls.map(([, , key]) => key)).toEqual(['key-1', 'key-2']);
		expect(component.mayHaveStarted).toBe(true);
	});

	it.each([
		['must be given', stateOf()],
		['may be left out', CONTINUES]
	])('says in which time zone the days are where they %s', (_what, syncState) => {
		open({ syncState });

		expect(query('days-utc')?.textContent).toContain('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.START.DAYS_UTC');
	});

	it('closes with nothing on cancel', () => {
		open();

		(query<HTMLButtonElement>('cancel') as HTMLButtonElement).click();

		expect(close).toHaveBeenCalledWith(undefined);
		expect(startRun).not.toHaveBeenCalled();
	});

	it('names the dialog and each field for screen readers', () => {
		open();
		const host = fixture.nativeElement as HTMLElement;
		const dialog = host.querySelector('[role="dialog"]') as HTMLElement;

		expect(host.querySelector(`#${dialog.getAttribute('aria-labelledby')}`)?.textContent).toContain('START.TITLE');
		for (const id of ['hubstaff-run-organization', 'hubstaff-run-start', 'hubstaff-run-end']) {
			expect(host.querySelector(`label[for="${id}"]`)).not.toBeNull();
			expect(host.querySelector(`input#${id}`)).not.toBeNull();
		}
	});
});
