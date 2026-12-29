import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SettingsComponent } from './settings.component';
import { environment } from '@gauzy/ui-config';
import { GAUZY_ENV } from '../constants';
import { FormsModule } from '@angular/forms';
import { LanguageSelectorComponent } from '../language/language-selector.component';
describe('SettingsComponent', () => {
	let component: SettingsComponent;
	let fixture: ComponentFixture<SettingsComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [SettingsComponent],
			// The desktop apps provide this library's GAUZY_ENV token as the web environment plus their own
			// flags (apps/desktop/src/main.ts). The web environment is enough for a render.
			providers: [{ provide: GAUZY_ENV, useValue: environment }]
		})
			// LanguageSelectorComponent (rendered inside settings) binds `[(ngModel)]` on its nb-select but does
			// not import FormsModule, so the zone test env rejects the template. The binding is dead in the app
			// too (`[(selected)]` next to it does the work); giving the child FormsModule here keeps this spec
			// about SettingsComponent. Tracked as a separate template fix.
			.overrideComponent(LanguageSelectorComponent, { add: { imports: [FormsModule] } })
			.compileComponents();
	});
	beforeEach(() => {
		fixture = TestBed.createComponent(SettingsComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	/** The panel on the Timer page, which stays open while the timer window reads the organization's settings again. */
	describe('what is measured', () => {
		const measured = () => fixture.nativeElement.querySelector('ngx-what-is-measured');
		const activityLevel = () => measured().querySelector('.activity-level dd').textContent.trim();
		const openTimerPage = () => {
			component.authSetting = { isLogout: false, timeTrackingControls: true, measureActivityLevel: true };
			component.selectMenu('TIMER_TRACKER.TIMER');
			fixture.detectChanges();
		};
		const timerRead = (data: Record<string, unknown>) => {
			component.handleIpcEvent(null, { type: 'auth_setting_update', data });
			fixture.detectChanges();
		};

		it('follows what the timer read last while the page is open', () => {
			openTimerPage();
			expect(activityLevel()).toBe('TIMER_TRACKER.WHAT_IS_MEASURED.ACTIVITY_LEVEL_ON');

			timerRead({ timeTrackingControls: true, measureActivityLevel: false });
			expect(activityLevel()).toBe('TIMER_TRACKER.WHAT_IS_MEASURED.ACTIVITY_LEVEL_OFF');

			// A read whose features failed says nothing about them: what was read before stays
			timerRead({ allowScreenshotCapture: false });
			expect(activityLevel()).toBe('TIMER_TRACKER.WHAT_IS_MEASURED.ACTIVITY_LEVEL_OFF');

			timerRead({ timeTrackingControls: false, measureActivityLevel: true });
			expect(measured().textContent.trim()).toBe('');
		});

		it('is left out of the agent app, whose settings it does not state', () => {
			jest.spyOn(component, 'isAgent', 'get').mockReturnValue(true);
			openTimerPage();

			expect(measured()).toBeNull();
		});
	});
});
