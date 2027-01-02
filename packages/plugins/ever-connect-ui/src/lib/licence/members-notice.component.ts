import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { browserStorage } from './browser-storage';
import {
	dismissNotice,
	LicenceNotice,
	noticeAction,
	noticeText,
	openEverPage,
	readDismissals,
	shouldShowNotice
} from './licence.logic';
import { EverConnectLicenceService } from './licence.service';

/**
 * The one licence suggestion of the admin area, a strip above the page for owners and administrators of
 * a self-hosted installation:
 *
 * - more members than the licence covers: "You have 27 members. Your membership covers 25. Add 2 members:
 *   $5 per member per month." with "Add members" (app.ever.co);
 * - more than 25 members and no licence: "You have 31 members. Free and open source. Running it for your
 *   business? Membership of Ever Platform covers 25 members, and $5 per additional member per month." with "See memberships";
 * - at or under the number: nothing.
 *
 * Dismiss hides it for this person in this browser for at least 30 days, and it comes back only if the
 * gap has grown since. It is a suggestion: it covers nothing, opens nothing by itself and blocks nothing.
 */
@Component({
	selector: 'ngx-ever-connect-members-notice',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, TranslatePipe],
	template: `
		@if (view(); as notice) {
			<div class="members-notice" role="status" aria-live="polite" data-test="members-notice">
				<p class="notice-text" data-test="members-notice-text">
					{{ notice.text.key | translate: notice.text.params }}
				</p>
				<div class="notice-actions">
					<button
						nbButton
						size="tiny"
						status="primary"
						type="button"
						data-test="members-notice-action"
						(click)="open(notice.action.url)"
					>
						{{ notice.action.label | translate }}
					</button>
					<button
						nbButton
						ghost
						size="tiny"
						type="button"
						data-test="members-notice-dismiss"
						(click)="dismiss()"
					>
						{{ 'EVER_CONNECT.MEMBERS_NOTICE.DISMISS' | translate }}
					</button>
				</div>
			</div>
		}
	`,
	styles: [
		`
			:host {
				display: block;
			}
			.members-notice {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				justify-content: space-between;
				gap: 0.25rem 0.75rem;
				margin-bottom: 0.75rem;
				padding: 0.375rem 0.75rem;
				border: 1px solid var(--gauzy-border-default-color);
				border-radius: calc(var(--border-radius) / 2);
				background: var(--gauzy-card-2);
				color: var(--gauzy-text-color-1);
				font-size: 0.75rem;
				line-height: 1.125rem;
			}
			.notice-text {
				margin: 0;
				flex: 1 1 18rem;
				font-size: inherit;
				line-height: inherit;
				font-variant-numeric: tabular-nums;
			}
			.notice-actions {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				gap: 0.375rem;
			}
		`
	]
})
export class MembersNoticeComponent {
	private readonly licence = inject(EverConnectLicenceService);
	private readonly current = toSignal(this.licence.summary$, { initialValue: null });
	/**
	 * What was dismissed on this page, by person and kind of notice: the strip leaves at once, also in a
	 * browser that keeps nothing (there it is back when the page is loaded again).
	 */
	private readonly dismissedHere = signal<ReadonlySet<string>>(new Set());

	/** The notice to show now, or `null`. */
	protected readonly view = computed(() => {
		const current = this.current();
		const notice = current?.summary.notice;
		if (!current || !notice || this.dismissedHere().has(dismissedKey(current.userId, notice.kind))) {
			return null;
		}
		const action = noticeAction(current.summary);
		if (!action || !shouldShowNotice(notice, readDismissals(browserStorage(), current.userId), Date.now())) {
			return null;
		}
		return { text: noticeText(notice, current.summary.pricing), action };
	});

	/** The one action of the strip: a button that opens Ever's page in a new tab. */
	protected open(url: string): void {
		openEverPage(url);
	}

	protected dismiss(): void {
		const current = this.current();
		const notice = current?.summary.notice;
		if (!current || !notice) {
			return;
		}
		dismissNotice(browserStorage(), current.userId, notice, Date.now());
		this.dismissedHere.update((seen) => new Set(seen).add(dismissedKey(current.userId, notice.kind)));
	}
}

/** One entry for each person and kind of notice: dismissing "no licence" does not hide "over your licence". */
const dismissedKey = (userId: string, kind: LicenceNotice['kind']): string => `${userId}:${kind}`;
