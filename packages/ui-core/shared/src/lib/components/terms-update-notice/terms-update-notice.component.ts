import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Subscription, catchError, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { IRolePermission, ITermsAcceptanceDocument, IUser, PermissionsEnum } from '@gauzy/contracts';
import { AuthService, Store } from '@gauzy/ui-core/core';

type AcceptState = 'idle' | 'saving' | 'error';

/** What the notice can say about one version of the Terms. Dates and periods are part of that version. */
interface ITermsVersionNotice {
	/** Translation key: what changed, in one sentence. */
	summaryKey: string;
	/** Translation key: until when the present Terms stay in force. */
	inForceKey: string;
	/** The page that lists the changes. */
	changesUrl: string;
}

/**
 * By published version. A version that is not listed gets a neutral sentence, which promises no date and no period,
 * and no link to a list of changes.
 */
const VERSION_NOTICES: Readonly<Record<string, ITermsVersionNotice>> = {
	'1.2.0': {
		summaryKey: 'TERMS_UPDATE.VERSION_1_2_0.SUMMARY',
		inForceKey: 'TERMS_UPDATE.VERSION_1_2_0.IN_FORCE',
		changesUrl: 'https://ever.co/tos/2027-01-20'
	}
};

/**
 * "Our Terms of Service have changed": a banner for a signed-in user who has not accepted the current Terms.
 *
 * The API decides who sees it (`GET /terms/pending`). It answers an empty list unless the installation has
 * switched the notice on, so a self-hosted install never shows it, and a failed read shows nothing either.
 *
 * It blocks nothing. "Later" puts it off until the next sign-in, for this user and this version. "Accept" posts
 * back the document exactly as the server returned it; once that is recorded, the API stops asking for it.
 *
 * Only the Terms of Service are announced here, because they are the only document the text names: another
 * pending document is neither shown nor accepted along with them.
 */
@Component({
	selector: 'ngx-terms-update-notice',
	standalone: true,
	imports: [NbButtonModule, TranslatePipe],
	templateUrl: './terms-update-notice.component.html',
	changeDetection: ChangeDetectionStrategy.OnPush,
	styleUrls: ['./terms-update-notice.component.scss']
})
export class TermsUpdateNoticeComponent implements OnInit {
	private readonly store = inject(Store);
	private readonly authService = inject(AuthService);
	private readonly translate = inject(TranslateService);
	private readonly location = inject(Location);
	private readonly destroyRef = inject(DestroyRef);

	/** The Terms to accept; `null` shows nothing. */
	readonly document = signal<ITermsAcceptanceDocument | null>(null);
	readonly state = signal<AcceptState>('idle');

	/** The text of this version, if it has one of its own. */
	readonly version = computed<ITermsVersionNotice | null>(() => VERSION_NOTICES[this.document()?.version] ?? null);

	/** Where the new Terms can be read: an absolute link as it is, a path as a page of this app. */
	readonly documentUrl = computed<string | null>(() => {
		const url = this.document()?.url;
		if (!url) {
			return null;
		}
		return /^https?:\/\//i.test(url) ? url : this.location.prepareExternalUrl(url);
	});

	/** The API records an acceptance only for a role that may edit its own profile; others are just told. */
	readonly canAccept = toSignal(
		this.store.userRolePermissions$.pipe(
			map((permissions: IRolePermission[]) =>
				(permissions ?? []).some((it) => it.permission === PermissionsEnum.PROFILE_EDIT && it.enabled)
			)
		),
		{ initialValue: false }
	);

	private userId: string | null = null;
	private acceptSubscription: Subscription | null = null;

	ngOnInit(): void {
		this.store.user$
			.pipe(
				map((user: IUser) => user?.id ?? null),
				distinctUntilChanged(),
				switchMap((userId) => {
					// Another user: nothing said to, or asked by, the previous one applies any more.
					this.userId = userId;
					this.acceptSubscription?.unsubscribe();
					this.document.set(null);
					this.state.set('idle');

					return userId
						? this.authService
								.getPendingTermsDocuments(this.translate.getCurrentLang())
								.pipe(catchError(() => of<ITermsAcceptanceDocument[]>([])))
						: of<ITermsAcceptanceDocument[]>([]);
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((documents) => {
				const terms = documents?.find(({ documentId }) => documentId.startsWith('tos:')) ?? null;
				this.document.set(terms && this.store.postponedTermsNotice !== this.noticeKey(terms) ? terms : null);
			});
	}

	/** Accept the Terms shown. The notice stays, with a short error, when the API did not record it. */
	accept(): void {
		const terms = this.document();
		if (!terms || this.state() === 'saving') {
			return;
		}
		this.state.set('saving');

		const { documentId, version, sha256, locale } = terms;
		this.acceptSubscription = this.authService
			.acceptTerms([{ documentId, version, sha256, locale }])
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: () => this.document.set(null),
				error: () => this.state.set('error')
			});
	}

	/** Hide the notice until the next sign-in. */
	later(): void {
		const terms = this.document();
		if (terms) {
			this.store.postponedTermsNotice = this.noticeKey(terms);
			this.document.set(null);
		}
	}

	/** One user and one version: somebody else, or a newer version, is not covered by "Later". */
	private noticeKey({ documentId, version }: ITermsAcceptanceDocument): string {
		return `${this.userId}|${documentId}@${version}`;
	}
}
