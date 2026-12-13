import { Directive, HostBinding, HostListener, Input, inject } from '@angular/core';
import { environment } from '@gauzy/ui-config';
import { ElectronService } from '../electron/services';

export type LegalPage = 'terms' | 'privacy';

/**
 * Links to the Terms of Service or the Privacy Policy this build is configured with.
 *
 * The web marketplace renders the same forms as the desktop apps. A browser follows the link by itself; a desktop
 * window must not load a website, so there the page opens in the user's browser, as from the About window.
 */
@Directive({ selector: 'a[gauzyLegalLink]' })
export class LegalLinkDirective {
	private readonly _electronService = inject(ElectronService);

	@Input({ required: true }) gauzyLegalLink!: LegalPage;

	@HostBinding('href')
	get url(): string {
		if (this.gauzyLegalLink === 'privacy') {
			return environment.PLATFORM_PRIVACY_URL;
		}
		return environment.PLATFORM_TOS_URL;
	}

	@HostListener('click', ['$event'])
	async open(event: Event): Promise<void> {
		// The link stands inside a checkbox label: reading the page must not tick the box
		event.stopPropagation();

		const { shell } = this._electronService;
		if (!shell) {
			return;
		}
		event.preventDefault();
		await shell.openExternal(this.url);
	}

	// A middle click sends no `click`: left alone, a desktop app loads the website in a window of its own
	@HostListener('auxclick', ['$event'])
	async openOnMiddleClick(event: MouseEvent): Promise<void> {
		const isMiddleButton = event.button === 1;
		if (isMiddleButton) {
			await this.open(event);
		}
	}
}
