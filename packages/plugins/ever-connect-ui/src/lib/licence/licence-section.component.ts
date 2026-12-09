import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { connectionLine, licenceActions, membersLine, openEverPage } from './licence.logic';
import { EverConnectLicenceService } from './licence.service';

/**
 * The Licence section of Integrations > Ever Platform, for owners and administrators of a self-hosted
 * installation: whether it is connected, the licence certificate ids and plan of its document, its
 * members ("27 of 25 members", or "27 members" when what the licence covers is not known) and the
 * buttons the state calls for, each opening one of Ever's own pages in a new tab.
 *
 * It renders nothing for anyone else, on Ever's cloud, and while there is no answer. It shows what is
 * so and what could be done next; nothing on this page or elsewhere is limited by it.
 */
@Component({
	selector: 'ngx-ever-connect-licence',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, TranslatePipe],
	template: `
		@if (view(); as licence) {
			<section class="licence" data-test="licence-section" aria-labelledby="ever-connect-licence-title">
				<h3 id="ever-connect-licence-title">{{ 'EVER_CONNECT.LICENCE.TITLE' | translate }}</h3>
				<dl class="facts">
					<dt>{{ 'EVER_CONNECT.LICENCE.CONNECTION' | translate }}</dt>
					<dd data-test="licence-connection">{{ licence.connection.key | translate }}</dd>
					<dt>{{ 'EVER_CONNECT.LICENCE.LICENCE' | translate }}</dt>
					<dd data-test="licence-certificates">
						@if (licence.licensed) {
							@for (id of licence.ids; track id) {
								<code class="certificate" data-test="licence-id">{{ id }}</code>
							}
							@if (licence.planCode) {
								<span data-test="licence-plan">{{
									'EVER_CONNECT.LICENCE.PLAN' | translate: { plan: licence.planCode }
								}}</span>
							}
							@if (licence.status !== 'valid') {
								<span class="hint" data-test="licence-status">{{
									'EVER_CONNECT.LICENCE.STATUS.' + licence.status | translate
								}}</span>
							}
						} @else {
							{{ licence.noLicence | translate }}
						}
					</dd>
					<dt>{{ 'EVER_CONNECT.LICENCE.MEMBERS_LABEL' | translate }}</dt>
					<dd>
						<span class="members" data-test="licence-members">{{
							licence.members.key | translate: licence.members.params
						}}</span>
						<span class="hint" data-test="licence-counted">{{
							'EVER_CONNECT.LICENCE.COUNTED'
								| translate: { employees: licence.employees, agents: licence.agents }
						}}</span>
					</dd>
				</dl>
				@if (licence.connectHint) {
					<p class="hint" data-test="licence-connect-hint">{{ licence.connectHint | translate }}</p>
				}
				@if (licence.actions.length) {
					<div class="actions">
						@for (action of licence.actions; track action.id) {
							<button
								nbButton
								size="small"
								type="button"
								[status]="action.primary ? 'primary' : 'basic'"
								[outline]="!action.primary"
								[attr.data-test]="'licence-action-' + action.id"
								(click)="open(action.url)"
							>
								{{ action.label | translate }}
							</button>
						}
					</div>
				}
				<p class="hint" data-test="licence-optional">{{ 'EVER_CONNECT.LICENCE.OPTIONAL' | translate }}</p>
			</section>
		}
	`,
	styles: [
		`
			:host {
				display: block;
			}
			.licence {
				margin-bottom: 16px;
				padding-bottom: 16px;
				border-bottom: 1px solid var(--border-basic-color-3, #e4e9f2);
			}
			h3 {
				margin: 0 0 8px;
			}
			.facts {
				display: grid;
				grid-template-columns: max-content auto;
				gap: 4px 16px;
				margin: 8px 0 12px;
			}
			.facts dd {
				margin: 0;
				display: flex;
				flex-wrap: wrap;
				align-items: baseline;
				gap: 4px 12px;
			}
			.members {
				font-variant-numeric: tabular-nums;
			}
			.certificate {
				font-variant-numeric: tabular-nums;
			}
			.actions {
				display: flex;
				flex-wrap: wrap;
				gap: 8px;
				margin: 12px 0 8px;
			}
			.hint {
				margin: 0;
				opacity: 0.8;
			}
		`
	]
})
export class LicenceSectionComponent {
	private readonly licence = inject(EverConnectLicenceService);
	private readonly current = toSignal(this.licence.summary$, { initialValue: null });

	/** What the section shows, or `null` (nothing rendered). */
	protected readonly view = computed(() => {
		const summary = this.current()?.summary;
		if (!summary) {
			return null;
		}
		const licensed = summary.state === 'covered' || summary.state === 'over';
		return {
			connection: connectionLine(summary),
			licensed,
			ids: licensed ? (summary.licence?.ids ?? []) : [],
			planCode: licensed ? (summary.licence?.planCode ?? '') : '',
			status: licensed ? (summary.licence?.status ?? 'valid') : 'valid',
			// Not connected: the installation cannot know of a licence, so it does not say there is none.
			noLicence:
				summary.state === 'not_connected' ? 'EVER_CONNECT.LICENCE.NOT_KNOWN' : 'EVER_CONNECT.LICENCE.NONE',
			members: membersLine(summary),
			employees: summary.members.employees,
			agents: summary.members.agents,
			// Where the connect code goes, while it is not connected. Where the connection is switched off the
			// page says so itself, right below (`EVER_CONNECT.UNAVAILABLE`).
			connectHint:
				summary.state === 'not_connected' && summary.connectAvailable
					? 'EVER_CONNECT.LICENCE.HINT_CONNECT'
					: null,
			actions: licenceActions(summary)
		};
	});

	/** Each action is a button that opens Ever's page in a new tab: the section renders no link. */
	protected open(url: string): void {
		openEverPage(url);
	}
}
