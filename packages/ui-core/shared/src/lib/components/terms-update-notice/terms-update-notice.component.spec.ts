import { HashLocationStrategy, LocationStrategy } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslatePipe } from '@ngx-translate/core';
import { BehaviorSubject, Observable, Subject, of, throwError } from 'rxjs';
import { IRolePermission, ITermsAcceptanceDocument, IUser, PermissionsEnum } from '@gauzy/contracts';
import { AuthService, Store } from '@gauzy/ui-core/core';
import { TermsUpdateNoticeComponent } from './terms-update-notice.component';

describe('TermsUpdateNoticeComponent', () => {
	const USER = { id: 'u1' } as IUser;
	const TERMS: ITermsAcceptanceDocument = {
		documentId: 'tos:gauzy',
		version: '1.2.0',
		sha256: 'a'.repeat(64),
		locale: 'en',
		url: '/legal/tos',
		title: 'Terms of Service',
		effectiveDate: '2026-12-22'
	};
	const PRIVACY: ITermsAcceptanceDocument = { ...TERMS, documentId: 'privacy:gauzy', url: '/legal/privacy' };
	const CAN_EDIT_PROFILE = [{ permission: PermissionsEnum.PROFILE_EDIT, enabled: true }] as IRolePermission[];

	function setup(
		options: {
			user?: IUser | null;
			pending?: () => Observable<ITermsAcceptanceDocument[]>;
			accept?: () => Observable<unknown>;
			permissions?: IRolePermission[];
			postponed?: string | null;
		} = {}
	) {
		const user$ = new BehaviorSubject<IUser | null>(options.user === undefined ? USER : options.user);
		const store = {
			user$,
			userRolePermissions$: new BehaviorSubject(options.permissions ?? CAN_EDIT_PROFILE),
			postponedTermsNotice: options.postponed ?? null
		};
		const authService = {
			getPendingTermsDocuments: jest.fn(options.pending ?? (() => of([TERMS]))),
			acceptTerms: jest.fn(options.accept ?? (() => of([])))
		};

		TestBed.configureTestingModule({
			imports: [TermsUpdateNoticeComponent],
			providers: [
				provideTranslateService(),
				// The web app uses hash routes.
				{ provide: LocationStrategy, useClass: HashLocationStrategy },
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: authService }
			]
		});
		TestBed.overrideComponent(TermsUpdateNoticeComponent, {
			set: { imports: [TranslatePipe], schemas: [NO_ERRORS_SCHEMA] }
		});

		const fixture = TestBed.createComponent(TermsUpdateNoticeComponent);
		fixture.detectChanges();

		/** An element of the notice, as it stands now. */
		const find = (selector: string): HTMLElement | null => {
			fixture.detectChanges();
			return fixture.nativeElement.querySelector(selector);
		};
		const click = (selector: string): void => (find(selector) as HTMLElement).click();

		return { authService, store, user$, find, click };
	}

	const NOTICE = '.terms-update-notice';

	afterEach(() => TestBed.resetTestingModule());

	describe('shows', () => {
		it('a labelled region with both links and both buttons for pending Terms', () => {
			const { find } = setup();

			// A section with a name is a region to assistive technology.
			expect(find(NOTICE)?.tagName).toBe('SECTION');
			expect(find(`#${find(NOTICE)?.getAttribute('aria-labelledby')}`)?.textContent).toContain(
				'TERMS_UPDATE.TITLE'
			);
			expect(find('.notice-read')?.getAttribute('href')).toBe('#/legal/tos');
			expect(find('.notice-changes')?.getAttribute('href')).toBe('https://ever.co/tos/2027-01-20');
			expect(find('.notice-accept')).not.toBeNull();
			expect(find('.notice-later')).not.toBeNull();
		});

		it('the text of version 1.2.0 for that version only', () => {
			const { find } = setup();

			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.VERSION_1_2_0.SUMMARY');
			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.VERSION_1_2_0.IN_FORCE');
		});

		it('a neutral text, without a list of changes, for any other version', () => {
			const { find } = setup({ pending: () => of([{ ...TERMS, version: '1.3.0' }]) });

			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.NEW_VERSION');
			expect(find('.notice-text')?.textContent).not.toContain('VERSION_1_2_0');
			expect(find('.notice-changes')).toBeNull();
		});

		it('an absolute link of the document as it is', () => {
			const url = 'https://example.test/terms';
			const { find } = setup({ pending: () => of([{ ...TERMS, url }]) });

			expect(find('.notice-read')?.getAttribute('href')).toBe(url);
		});

		it('no Accept to a role whose acceptance the API would refuse, which is told all the same', () => {
			const { find } = setup({ permissions: [] });

			expect(find(NOTICE)).not.toBeNull();
			expect(find('.notice-accept')).toBeNull();
			expect(find('.notice-later')).not.toBeNull();
		});
	});

	describe('shows nothing', () => {
		it('when nothing is pending, or the installation has the notice off', () => {
			const { find } = setup({ pending: () => of([]) });

			expect(find(NOTICE)).toBeNull();
		});

		it('when the read fails', () => {
			const { find } = setup({ pending: () => throwError(() => new Error('offline')) });

			expect(find(NOTICE)).toBeNull();
		});

		it('when only another document is pending', () => {
			const { find } = setup({ pending: () => of([PRIVACY]) });

			expect(find(NOTICE)).toBeNull();
		});

		it('and asks nothing, while nobody is signed in', () => {
			const { authService, find } = setup({ user: null });

			expect(authService.getPendingTermsDocuments).not.toHaveBeenCalled();
			expect(find(NOTICE)).toBeNull();
		});
	});

	describe('Accept', () => {
		it('posts exactly the Terms the server returned, and nothing else that is pending, then hides', () => {
			const { authService, find, click } = setup({ pending: () => of([TERMS, PRIVACY]) });

			click('.notice-accept');

			const { documentId, version, sha256, locale } = TERMS;
			expect(authService.acceptTerms.mock.calls).toEqual([[[{ documentId, version, sha256, locale }]]]);
			expect(find(NOTICE)).toBeNull();
		});

		it('posts once while the answer is under way', () => {
			const answer = new Subject<unknown>();
			const { authService, find, click } = setup({ accept: () => answer });

			click('.notice-accept');
			click('.notice-accept');

			expect(authService.acceptTerms).toHaveBeenCalledTimes(1);
			expect(find(NOTICE)).not.toBeNull();

			answer.next([]);

			expect(find(NOTICE)).toBeNull();
		});

		it('keeps the notice with a short error when the call fails, and can be tried again', () => {
			let answer: Observable<unknown> = throwError(() => new Error('offline'));
			const { find, click } = setup({ accept: () => answer });

			expect(find('[role="status"]')?.textContent?.trim()).toBe('');

			click('.notice-accept');

			expect(find(NOTICE)).not.toBeNull();
			expect(find('[role="status"]')?.textContent?.trim()).toBe('TERMS_UPDATE.ACCEPT_FAILED');

			answer = of([]);
			click('.notice-accept');

			expect(find(NOTICE)).toBeNull();
		});
	});

	describe('Later', () => {
		it('hides the notice, records nothing with the API and survives a page reload', () => {
			const { authService, store, find, click } = setup();

			click('.notice-later');

			expect(find(NOTICE)).toBeNull();
			expect(authService.acceptTerms).not.toHaveBeenCalled();

			TestBed.resetTestingModule();

			expect(setup({ postponed: store.postponedTermsNotice }).find(NOTICE)).toBeNull();
		});

		it('does not cover another user or a newer version', () => {
			const { store, click } = setup();
			click('.notice-later');
			const postponed = store.postponedTermsNotice;

			TestBed.resetTestingModule();
			expect(setup({ postponed, user: { id: 'u2' } as IUser }).find(NOTICE)).not.toBeNull();

			TestBed.resetTestingModule();
			const pending = () => of([{ ...TERMS, version: '1.3.0' }]);
			expect(setup({ postponed, pending }).find(NOTICE)).not.toBeNull();
		});
	});

	it('asks again for the next user and drops what the previous one had under way', () => {
		const answer = new Subject<unknown>();
		const { authService, user$, find, click } = setup({ accept: () => answer });
		click('.notice-accept');

		user$.next({ id: 'u2' } as IUser);
		answer.next([]);

		expect(authService.getPendingTermsDocuments).toHaveBeenCalledTimes(2);
		expect(find(NOTICE)).not.toBeNull();
	});
});
