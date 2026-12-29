// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Store } from '@gauzy/ui-core/core';
import { AdminConsolePermission } from '../../admin-console-ui.constants';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { ALL_CONSOLE_PERMISSIONS, speakEnglish, storeWith } from '../../testing/console-fixtures';
import { AdminConsoleShellComponent } from './admin-console-shell.component';

@Component({ template: 'page' })
class PageStubComponent {}

describe('AdminConsoleShellComponent', () => {
	async function open(permissions = ALL_CONSOLE_PERMISSIONS, url = '/pages/settings/administration') {
		TestBed.configureTestingModule({
			providers: [
				provideRouter([
					{
						path: 'pages/settings/administration',
						component: AdminConsoleShellComponent,
						children: ['', 'jobs', 'jobs/:jobId', 'workers', 'queues', 'dead-letters'].map((path) => ({
							path,
							component: PageStubComponent
						}))
					}
				]),
				{ provide: Store, useValue: storeWith(permissions) }
			]
		});
		speakEnglish();
		const harness = await RouterTestingHarness.create(url);
		const el = harness.routeNativeElement as HTMLElement;
		const links = () => [...el.querySelectorAll<HTMLAnchorElement>('[data-test="sections"] a')];
		return { harness, el, links, names: () => links().map((link) => link.textContent?.trim()) };
	}

	it('names the console and the areas the person may open', async () => {
		const { el, names } = await open();
		expect(el.querySelector('h4')?.textContent).toContain('Administration');
		expect(names()).toEqual(['Overview', 'Background jobs', 'Workers', 'Queues', 'Failed jobs']);
	});

	it('leaves out what the permissions do not open', async () => {
		const { names } = await open([AdminConsolePermission.JOBS_VIEW]);
		expect(names()).toEqual(['Overview', 'Background jobs', 'Workers', 'Queues']);
	});

	it('says to a screen reader which page is open, a job’s own page counting as the jobs', async () => {
		const { links } = await open(undefined, '/pages/settings/administration/jobs/mail');
		const current = links().filter((link) => link.getAttribute('aria-current') === 'page');
		expect(current.map((link) => link.textContent?.trim())).toEqual(['Background jobs']);
	});

	it('drops the installation’s areas once the API said the person is not the operator, until it answers them', async () => {
		const { harness, names } = await open();
		const access = harness.routeDebugElement?.injector.get(AdminConsoleAccessService);
		access?.noteOutcome('failed');
		harness.detectChanges();
		expect(names()).toHaveLength(5);
		access?.noteOutcome('operator');
		harness.detectChanges();
		expect(names()).toEqual(['Overview']);
		expect(TestBed.inject(Router).url).toBe('/pages/settings/administration');
		access?.noteOutcome('failed');
		harness.detectChanges();
		expect(names()).toEqual(['Overview']);
		access?.noteOutcome(null);
		harness.detectChanges();
		expect(names()).toHaveLength(5);
	});
});
