import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { BehaviorSubject } from 'rxjs';
import { HubstaffAuthorizationState, HubstaffSyncMode, IHubstaffSyncState, IntegrationEntity } from '@gauzy/contracts';
import { HubstaffService } from '@gauzy/ui-core/core';
import { SettingsDialogComponent } from './settings-dialog.component';
import { IntegrationHubstaffModule } from '../../integration-hubstaff-ui.module';

const stateOf = (over: Partial<IHubstaffSyncState> = {}): IHubstaffSyncState =>
	({
		integrationId: '11111111-1111-4111-8111-111111111111',
		syncMode: HubstaffSyncMode.CHANGES,
		updateMarginHours: 48,
		fullRunEveryDays: 7,
		authorizationState: HubstaffAuthorizationState.OK,
		...over
	}) as IHubstaffSyncState;

const ENTITIES = [
	{
		entity: IntegrationEntity.PROJECT,
		sync: true,
		tiedEntities: [{ entity: IntegrationEntity.ACTIVITY, sync: true }]
	}
];

describe('SettingsDialogComponent', () => {
	let component: SettingsDialogComponent;
	let fixture: ComponentFixture<SettingsDialogComponent>;
	let close: jest.Mock;

	beforeEach(async () => {
		close = jest.fn();
		await TestBed.configureTestingModule({
			// Not standalone: import the plugin NgModule that declares it, for the template's real scope.
			imports: [IntegrationHubstaffModule],
			providers: [
				{ provide: NbDialogRef, useValue: { close } },
				{
					provide: HubstaffService,
					useValue: {
						entitiesToSync$: new BehaviorSubject({ previousValue: [], currentValue: ENTITIES }),
						dateRangeActivity$: new BehaviorSubject({ start: new Date(), end: new Date() }),
						setActivityDateRange: jest.fn()
					}
				}
			],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});

	function open(context: Partial<SettingsDialogComponent> = {}) {
		fixture = TestBed.createComponent(SettingsDialogComponent);
		component = fixture.componentInstance;
		Object.assign(component, context);
		fixture.detectChanges();
	}

	const query = <T extends HTMLElement>(name: string) =>
		(fixture.nativeElement as HTMLElement).querySelector<T>(`[data-test="${name}"]`);

	function type(name: string, value: string) {
		const input = query<HTMLInputElement>(name) as HTMLInputElement;
		input.value = value;
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	}

	const save = () => query<HTMLButtonElement>('save') as HTMLButtonElement;

	it('is as it was with sync runs off: the days of the time imported, no sync options, and a plain save', () => {
		open();

		expect((fixture.nativeElement as HTMLElement).querySelector('nb-rangepicker')).not.toBeNull();
		expect(query('sync-options')).toBeNull();
		save().click();

		expect(close).toHaveBeenCalledWith(true);
	});

	it('leaves the days to the start of a run with sync runs on', () => {
		open({ syncRunsEnabled: true });

		expect((fixture.nativeElement as HTMLElement).querySelector('nb-rangepicker')).toBeNull();
		expect(query('sync-options')).toBeNull();
		save().click();

		expect(close).toHaveBeenCalledWith(true);
	});

	it('shows the options of the connection and closes with the changed ones', () => {
		open({ syncRunsEnabled: true, syncState: stateOf() });
		expect(query<HTMLInputElement>('margin')?.value).toBe('48');
		expect(query<HTMLInputElement>('full-run-every')?.value).toBe('7');

		type('margin', '168');
		type('full-run-every', '30');
		save().click();

		expect(close).toHaveBeenCalledWith({
			syncOptions: { syncMode: HubstaffSyncMode.CHANGES, updateMarginHours: 168, fullRunEveryDays: 30 }
		});
	});

	it.each([
		['margin', '0'],
		['margin', '169'],
		['margin', '1.5'],
		['margin', ''],
		['full-run-every', '0'],
		['full-run-every', '31'],
		['full-run-every', '']
	])('does not save %s "%s"', (name, value) => {
		open({ syncRunsEnabled: true, syncState: stateOf() });

		type(name, value);

		expect(query(name)?.getAttribute('aria-invalid')).toBe('true');
		expect(save().disabled).toBe(true);
		component.save();
		expect(close).not.toHaveBeenCalled();
	});

	it('asks for the mode alone where every run reads everything in its range', () => {
		open({ syncRunsEnabled: true, syncState: stateOf({ syncMode: HubstaffSyncMode.RANGE }) });

		expect(query('margin')).toBeNull();
		expect(query('full-run-every')).toBeNull();
		save().click();

		expect(close).toHaveBeenCalledWith({ syncOptions: { syncMode: HubstaffSyncMode.RANGE } });
	});

	it('offers no linking of clients by name: nothing here can confirm its preview', () => {
		open({ syncRunsEnabled: true, syncState: stateOf() });

		expect(query('sync-options')?.querySelectorAll('nb-toggle, nb-checkbox')).toHaveLength(0);
	});
});
