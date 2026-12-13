import { Directive, HostBinding, HostListener, Input, inject } from '@angular/core';
import { GAUZY_ENV } from '../constants';
import { ElectronService } from '../electron/services';

export type LegalPage = 'terms' | 'privacy';

/**
 * Links to the Terms of Service or the Privacy Policy this build is configured with, and opens them in the
 * user's browser, as the About window does: a desktop window must not load a website itself.
 */
@Directive({ selector: 'a[gauzyLegalLink]' })
export class LegalLinkDirective {
	private readonly _environment = inject(GAUZY_ENV);
	private readonly _electronService = inject(ElectronService);

	@Input({ required: true }) gauzyLegalLink!: LegalPage;

	@HostBinding('href')
	get url(): string {
		if (this.gauzyLegalLink === 'privacy') {
			return this._environment.PLATFORM_PRIVACY_URL;
		}
		return this._environment.PLATFORM_TOS_URL;
	}

	@HostListener('click', ['$event'])
	async open(event: Event): Promise<void> {
		// The link stands inside a checkbox label: reading the page must not tick the box
		event.preventDefault();
		event.stopPropagation();
		await this._electronService.shell.openExternal(this.url);
	}
}
