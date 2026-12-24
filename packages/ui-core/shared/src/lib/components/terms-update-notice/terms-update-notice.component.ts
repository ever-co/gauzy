import { Location } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	OnInit,
	computed,
	effect,
	inject,
	signal,
	viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Subscription, catchError, distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { ITermsPendingDocument, IUser } from '@gauzy/contracts';
import { AuthService, Store } from '@gauzy/ui-core/core';

type AcceptState = 'idle' | 'saving' | 'error';

/** How much of the title must be on the screen for the notice to count as seen. */
const SEEN_RATIO = 0.9;

/** What the notice can say about one version of the Terms, besides the day the API names for it. */
interface ITermsVersionNotice {
	/** Translation key: what changed, in one sentence. */
	summaryKey: string;
	/** The page that lists the changes. */
	changesUrl: string;
}

/** By published version. A version that is not listed gets no summary and no link to a list of changes. */
const VERSION_NOTICES: Readonly<Record<string, ITermsVersionNotice>> = {
	'1.2.0': {
		summaryKey: 'TERMS_UPDATE.VERSION_1_2_0.SUMMARY',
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
 * Once its title is on the screen it tells the API so, because the new Terms apply to a person some time after they
 * first saw this. The API keeps the first time and answers the day, which the notice then names.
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
	readonly document = signal<ITermsPendingDocument | null>(null);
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

	/** Only there while the notice is. */
	private readonly title = viewChild<ElementRef<HTMLElement>>('title');

	private userId: string | null = null;
	private acceptSubscription: Subscription | null = null;

	constructor() {
		// The browser does not report on a tab in the background, so a notice nobody looked at is not "seen".
		effect((onCleanup) => {
			const title = this.title()?.nativeElement;
			const terms = this.document();
			if (!title || !terms || terms.firstSeenAt) {
				return;
			}

			const observer = new IntersectionObserver(
				(entries) => {
					if (entries.some(({ intersectionRatio }) => intersectionRatio >= SEEN_RATIO)) {
						observer.disconnect();
						// A report that was already on its way when the notice went, or the user changed, is nobody's.
						if (this.document() === terms) {
							this.reportSeen(terms);
						}
					}
				},
				{ threshold: SEEN_RATIO }
			);
			observer.observe(title);
			onCleanup(() => observer.disconnect());
		});
	}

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
								.pipe(catchError(() => of<ITermsPendingDocument[]>([])))
						: of<ITermsPendingDocument[]>([]);
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((documents) => {
				const terms = documents?.find(({ documentId }) => documentId.startsWith('tos:')) ?? null;
				this.document.set(terms && this.store.postponedTermsNotice !== this.noticeKey(terms) ? terms : null);
			});
	}

	/**
	 * The day from which the new Terms apply to this person, in the language of the page; empty for a version without
	 * one. It is a calendar day, the same in every time zone.
	 */
	appliesFrom(): string {
		const day = this.document()?.appliesFrom;
		return day
			? new Intl.DateTimeFormat(this.translate.getCurrentLang() || undefined, {
					dateStyle: 'long',
					timeZone: 'UTC'
				}).format(new Date(day))
			: '';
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

	/** Tell the API that this notice was shown. If that fails, the next page load that shows it tells it again. */
	private reportSeen(terms: ITermsPendingDocument): void {
		const { documentId, version } = terms;
		this.authService
			.markTermsNoticeSeen({ documentId, version })
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: (dates) => {
					if (dates?.firstSeenAt) {
						this.document.update((shown) => (shown === terms ? { ...shown, ...dates } : shown));
					}
				},
				error: () => undefined
			});
	}

	/** One user and one version: somebody else, or a newer version, is not covered by "Later". */
	private noticeKey({ documentId, version }: ITermsPendingDocument): string {
		return `${this.userId}|${documentId}@${version}`;
	}
}
