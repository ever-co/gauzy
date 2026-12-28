import { Directive, forwardRef, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogService, NbToggleModule } from '@nebular/theme';
import { BehaviorSubject, of } from 'rxjs';
import { FeatureEnum, IFeatureOrganization, IOrganization } from '@gauzy/contracts';
import {
	AccountingTemplateService,
	OrganizationEditStore,
	OrganizationsService,
	OrganizationTaskSettingService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { EditOrganizationOtherSettingsComponent } from './edit-organization-other-settings.component';

const ORGANIZATION_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const CONTROLS = ['timeFollowsTaskProject', 'allowWebTimer', 'measureActivityLevel'] as const;

/** Stands in for the fields this spec does not read, so the form binds to them without rendering their components. */
@Directive({
	selector: 'nb-select, ng-select, ga-timezone-selector, ga-timer-picker',
	providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => OtherFieldDirective), multi: true }],
	standalone: false
})
class OtherFieldDirective implements ControlValueAccessor {
	writeValue = (): void => undefined;
	registerOnChange = (): void => undefined;
	registerOnTouched = (): void => undefined;
}

/**
 * The Timer section offers the three time tracking controls while the feature is on, with the values the
 * organization stores, and saves them with the other settings. With the feature off they are neither shown nor sent.
 */
describe('EditOrganizationOtherSettingsComponent — the time tracking controls', () => {
	let fixture: ComponentFixture<EditOrganizationOtherSettingsComponent>;
	let controlsEnabled: boolean;
	let organizationsService: { update: jest.Mock };

	beforeEach(() => {
		controlsEnabled = true;
		organizationsService = { update: jest.fn(async (id: string, input: object) => ({ id, ...input })) };
	});

	/** Opens the settings of an organization that stores the given values. */
	const open = async (stored: Partial<IOrganization> = {}) => {
		const organization = {
			id: ORGANIZATION_ID,
			name: 'Acme Studio',
			defaultValueDateType: 'TODAY',
			allowScreenshotCapture: false,
			...stored
		} as IOrganization;

		await TestBed.configureTestingModule({
			imports: [ReactiveFormsModule, NbToggleModule],
			declarations: [EditOrganizationOtherSettingsComponent, OtherFieldDirective],
			providers: [
				{
					provide: ActivatedRoute,
					useValue: { parent: { data: new BehaviorSubject({ organization }).asObservable() } }
				},
				{ provide: Router, useValue: { navigate: jest.fn() } },
				{ provide: NbDialogService, useValue: { open: jest.fn() } },
				{ provide: OrganizationsService, useValue: organizationsService },
				{ provide: OrganizationTaskSettingService, useValue: { create: jest.fn(() => of({})) } },
				{ provide: ToastrService, useValue: { success: jest.fn(), danger: jest.fn(), error: jest.fn() } },
				{ provide: OrganizationEditStore, useValue: {} },
				{ provide: AccountingTemplateService, useValue: { getAll: jest.fn(async () => ({ items: [] })) } },
				{
					provide: Store,
					useValue: {
						// The toggle of the organization asked for, or else what the app has loaded
						hasFeatureEnabled: (feature: FeatureEnum, toggles: IFeatureOrganization[] = []) =>
							feature === FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS &&
							(toggles.find((toggle) => toggle.feature.code === feature)?.isEnabled ?? controlsEnabled)
					}
				}
			],
			// The accordion, the icons and the other fields are not what is read here
			schemas: [NO_ERRORS_SCHEMA]
		}).compileComponents();

		fixture = TestBed.createComponent(EditOrganizationOtherSettingsComponent);
		fixture.detectChanges();
		// The organization arrives after the component's debounce
		await fixture.whenStable();
		fixture.detectChanges();
		await fixture.whenStable();
	};

	const toggle = (control: string): HTMLElement | null =>
		fixture.nativeElement.querySelector(`#settings-section-timer nb-toggle[formControlName="${control}"]`);
	const input = (control: string): HTMLInputElement => toggle(control)?.querySelector('input') as HTMLInputElement;

	const save = async (): Promise<Record<string, unknown>> => {
		await fixture.componentInstance.updateOrganizationSettings();

		expect(organizationsService.update).toHaveBeenCalledTimes(1);
		const [id, sent] = organizationsService.update.mock.calls[0];
		expect(id).toBe(ORGANIZATION_ID);
		return sent;
	};

	it('shows the three switches in the Timer section, with the defaults of an organization that never set them', async () => {
		await open();

		expect(input('timeFollowsTaskProject').checked).toBe(false);
		expect(input('allowWebTimer').checked).toBe(true);
		expect(input('measureActivityLevel').checked).toBe(true);
	});

	it.each([
		['timeFollowsTaskProject', 'TIME_FOLLOWS_TASK_PROJECT'],
		['allowWebTimer', 'ALLOW_WEB_TIMER'],
		['measureActivityLevel', 'MEASURE_ACTIVITY_LEVEL']
	])('names %s and gives it a help text', async (control, key) => {
		await open();

		const help = toggle(control)?.querySelector('button');
		expect(toggle(control)?.textContent).toContain(`ORGANIZATIONS_PAGE.EDIT.SETTINGS.${key}`);
		expect((help as unknown as { nbTooltip: string }).nbTooltip).toBe(
			`ORGANIZATIONS_PAGE.EDIT.SETTINGS.${key}_INFO`
		);
		// The button is an icon alone: its name is the help text
		expect(help?.getAttribute('aria-label')).toBe(`ORGANIZATIONS_PAGE.EDIT.SETTINGS.${key}_INFO`);
	});

	it('shows the values the organization stores', async () => {
		await open({ timeFollowsTaskProject: true, allowWebTimer: false, measureActivityLevel: false });

		expect(input('timeFollowsTaskProject').checked).toBe(true);
		expect(input('allowWebTimer').checked).toBe(false);
		expect(input('measureActivityLevel').checked).toBe(false);
	});

	it('saves the three switches with the other settings', async () => {
		await open({ trackAllDisplays: false } as Partial<IOrganization>);
		input('timeFollowsTaskProject').click();
		input('allowWebTimer').click();
		fixture.detectChanges();

		expect(await save()).toMatchObject({
			timeFollowsTaskProject: true,
			allowWebTimer: false,
			measureActivityLevel: true,
			trackAllDisplays: false
		});
	});

	it('neither shows nor sends them with the feature off, whatever the organization stores', async () => {
		controlsEnabled = false;
		await open({ timeFollowsTaskProject: true, allowWebTimer: false, measureActivityLevel: false });

		for (const control of CONTROLS) {
			expect(toggle(control)).toBeNull();
		}
		expect(toggle('trackAllDisplays')).not.toBeNull();

		const sent = await save();
		for (const control of CONTROLS) {
			expect(sent).not.toHaveProperty(control);
		}
		expect(sent).toHaveProperty('trackAllDisplays');
	});

	it.each([
		{ own: true, elsewhere: false },
		{ own: false, elsewhere: true }
	])('goes by the toggle of the organization being edited: $own there, $elsewhere elsewhere', async (state) => {
		controlsEnabled = state.elsewhere;
		const toggleOfItsOwn = {
			isEnabled: state.own,
			feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS }
		} as IFeatureOrganization;
		await open({ featureOrganizations: [toggleOfItsOwn] });

		const sent = await save();
		for (const control of CONTROLS) {
			expect(!!toggle(control)).toBe(state.own);
			expect(control in sent).toBe(state.own);
		}
	});
});
