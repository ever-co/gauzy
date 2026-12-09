import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY, Subject } from 'rxjs';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { GoalSettingsRecordPage, TITLE_KEY } from './goal-settings-record-page';

class TestPage extends GoalSettingsRecordPage<{ id: string; name: string }> {
	protected readonly path = 'test';
	protected async read() {
		return [];
	}
	protected describe(): void {
		// Nothing to work out.
	}
	async edit(): Promise<void> {
		// Nothing to edit.
	}
}

describe('GoalSettingsRecordPage tab title', () => {
	afterEach(() => TestBed.resetTestingModule());

	function setup(data: Record<string, unknown>) {
		let title = 'Gauzy';
		let language = 'en';
		const onLangChange = new Subject<void>();
		TestBed.configureTestingModule({
			providers: [
				{ provide: Title, useValue: { getTitle: () => title, setTitle: (value: string) => (title = value) } },
				{
					provide: TranslateService,
					useValue: { onLangChange, instant: (key: string) => `${language}:${key}`, getCurrentLang: () => language }
				},
				{ provide: ActivatedRoute, useValue: { paramMap: EMPTY, snapshot: { data } } },
				{ provide: Store, useValue: { selectedOrganization$: EMPTY } },
				{ provide: Router, useValue: {} },
				{ provide: NbDialogService, useValue: {} },
				{ provide: ToastrService, useValue: {} },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const page = TestBed.runInInjectionContext(() => new TestPage());
		page.ngOnInit();
		return {
			page,
			titleNow: () => title,
			// What the router does once the page is created.
			navigated: (value: string) => (title = value),
			changeLanguage: (value: string) => {
				language = value;
				onLangChange.next();
			}
		};
	}

	it('follows the language, and goes back to the previous page’s when the page is left', () => {
		const { page, titleNow, navigated, changeLanguage } = setup({ [TITLE_KEY]: 'GOALS_PAGE.SETTINGS.KPI' });
		navigated('en:GOALS_PAGE.SETTINGS.KPI');

		changeLanguage('fr');
		expect(titleNow()).toBe('fr:GOALS_PAGE.SETTINGS.KPI');

		page.ngOnDestroy();
		expect(titleNow()).toBe('Gauzy');
	});

	it('leaves the title alone on a route that states none', () => {
		const { titleNow, changeLanguage } = setup({});

		changeLanguage('fr');

		expect(titleNow()).toBe('Gauzy');
	});
});
