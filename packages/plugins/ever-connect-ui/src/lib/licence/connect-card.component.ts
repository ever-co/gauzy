import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Store } from '@gauzy/ui-core/core';
import { browserStorage } from './browser-storage';
import {
	answerConnectCard,
	CONNECT_BENEFITS,
	connectCardAnswered,
	ConnectCardChoice,
	DEFAULT_LICENCE_LINKS,
	isLicenceAudience,
	openEverPage,
	roleNameOf
} from './licence.logic';
import { EverConnectLicenceService } from './licence.service';

/**
 * The optional "Connect to Ever Platform" card of the first-run page (`/onboarding/tenant`), for the
 * person who sets the installation up: what connecting brings, and two buttons of the same weight.
 * "Connect" opens app.ever.co in a new tab (where a connect code is created); "Not now" removes the
 * card. Either answer is remembered in this browser, so the card is shown once.
 *
 * Nothing waits for it: the form of the page works with the card on screen, answered or not. It asks
 * for no licence key and no code, and it is not shown on an installation Ever operates.
 */
@Component({
	selector: 'ngx-ever-connect-card',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, TranslatePipe],
	template: `
		@switch (view()) {
			@case ('offer') {
				<section class="connect-card" data-test="connect-card" aria-labelledby="ever-connect-card-title">
					<h2 id="ever-connect-card-title">
						{{ 'EVER_CONNECT.CONNECT_CARD.TITLE' | translate }}
						<span class="optional">{{ 'EVER_CONNECT.CONNECT_CARD.OPTIONAL' | translate }}</span>
					</h2>
					<p class="lead">{{ 'EVER_CONNECT.CONNECT_CARD.LEAD' | translate }}</p>
					<ul class="benefits">
						@for (benefit of benefits; track benefit) {
							<li>{{ benefit | translate }}</li>
						}
					</ul>
					<div class="actions">
						<button
							nbButton
							outline
							status="basic"
							size="small"
							type="button"
							data-test="connect-card-connect"
							(click)="answer('connect')"
						>
							{{ 'EVER_CONNECT.CONNECT_CARD.CONNECT' | translate }}
						</button>
						<button
							nbButton
							outline
							status="basic"
							size="small"
							type="button"
							data-test="connect-card-not-now"
							(click)="answer('not_now')"
						>
							{{ 'EVER_CONNECT.CONNECT_CARD.NOT_NOW' | translate }}
						</button>
					</div>
				</section>
			}
			@case ('opened') {
				<p class="opened" role="status" data-test="connect-card-opened">
					{{ 'EVER_CONNECT.CONNECT_CARD.OPENED' | translate }}
				</p>
			}
		}
	`,
	styles: [
		`
			:host {
				display: block;
				width: 100%;
				max-width: 40rem;
			}
			.connect-card {
				margin: 0 0 16px;
				padding: 16px 20px;
				border: 1px solid var(--gauzy-border-default-color);
				border-radius: var(--border-radius);
				background: var(--gauzy-card-1);
				color: var(--gauzy-text-color-1);
				text-align: start;
			}
			h2 {
				display: flex;
				flex-wrap: wrap;
				align-items: baseline;
				gap: 4px 8px;
				margin: 0 0 4px;
				font-size: 1rem;
				line-height: 1.5rem;
				font-weight: 600;
			}
			.optional {
				font-size: 0.75rem;
				line-height: 1rem;
				font-weight: 400;
				color: var(--gauzy-text-color-2);
			}
			.lead {
				margin: 0 0 8px;
				font-size: 0.875rem;
				line-height: 1.25rem;
			}
			.benefits {
				display: grid;
				grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
				gap: 4px 24px;
				margin: 0 0 16px;
				padding-inline-start: 20px;
				font-size: 0.875rem;
				line-height: 1.25rem;
			}
			.actions {
				display: flex;
				flex-wrap: wrap;
				gap: 8px;
			}
			.actions > * {
				min-width: 7rem;
			}
			.opened {
				margin: 0 0 16px;
				font-size: 0.875rem;
				line-height: 1.25rem;
				color: var(--text-hint-color);
				text-align: start;
			}
		`
	]
})
export class ConnectCardComponent {
	private readonly store = inject(Store);
	private readonly licence = inject(EverConnectLicenceService);
	private readonly user = toSignal(this.store.user$, { initialValue: null });
	/** What happened to the card on this page. */
	private readonly answered = signal<ConnectCardChoice | null>(
		connectCardAnswered(browserStorage()) ? 'not_now' : null
	);
	/** "Connect" was pressed on this page: the place of the card says where the code goes. */
	private readonly opened = signal(false);

	protected readonly benefits = CONNECT_BENEFITS;
	protected readonly connectUrl = DEFAULT_LICENCE_LINKS.connect;

	/** `offer`: the card; `opened`: one line after "Connect"; `none`: nothing. */
	protected readonly view = computed<'offer' | 'opened' | 'none'>(() => {
		if (this.opened()) {
			return 'opened';
		}
		if (this.answered() || this.licence.everCloud() || !this.forThisPerson()) {
			return 'none';
		}
		return 'offer';
	});

	/**
	 * The person setting the installation up: signed in, and either still without a workspace (they are
	 * about to create it and become its owner) or an owner or administrator of one. Never a regular member.
	 */
	private forThisPerson(): boolean {
		const user = this.user();
		if (!user?.id) {
			return false;
		}
		return !user.tenantId || isLicenceAudience(roleNameOf(user));
	}

	protected answer(choice: ConnectCardChoice): void {
		answerConnectCard(browserStorage(), choice, Date.now());
		this.answered.set(choice);
		this.opened.set(choice === 'connect');
		if (choice === 'connect') {
			openEverPage(this.connectUrl);
		}
	}
}
