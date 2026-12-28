import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
	NbAlertModule,
	NbButtonModule,
	NbCardModule,
	NbDialogService,
	NbInputModule,
	NbSpinnerModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, EMPTY, merge, Observable, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, switchMap, tap } from 'rxjs/operators';
import { ID, IOrganization, ISequence, PermissionsEnum, SequenceResetPolicy } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { BUSINESS_DOCUMENTS_FEATURE } from '../business-documents-ui.constants';
import { SeriesAction, SeriesDialogComponent } from '../components/series-dialog.component';
import { configurationOf, formatNumber, isRestartDue, nextValueOf, withKeyPrefix } from '../numbering.helpers';
import { NumberingApiService } from '../services/numbering-api.service';

/** What the page shows. */
export type NumberingView = 'loading' | 'off' | 'no-organization' | 'forbidden' | 'error' | 'ready';

const NO_CHANNELS: ReadonlyMap<ID, string> = new Map();

/**
 * Settings → Numbering (`/pages/settings/numbering`): every number series of the organization with the number its next
 * document gets.
 *
 * - `SEQUENCES_VIEW` lists the series and narrows the list by the start of the key.
 * - `SEQUENCES_EDIT` adds three actions to each series: edit how its numbers look, move its counter forward, and restart
 *   it. Each opens {@link SeriesDialogComponent}, which shows the next number before anything is saved.
 *
 * Only where `FEATURE_BUSINESS_DOCUMENTS` is on: elsewhere the page asks the API for nothing and says it is off.
 *
 * Only series of the organization selected in the header are listed and changed, whatever the access token reaches (see
 * {@link NumberingApiService}).
 */
@Component({
	selector: 'ngx-numbering-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NbAlertModule, NbButtonModule, NbCardModule, NbInputModule, NbSpinnerModule, TranslatePipe],
	templateUrl: './numbering-page.component.html',
	styleUrl: './numbering-page.component.scss'
})
export class NumberingPageComponent {
	private readonly api = inject(NumberingApiService);
	private readonly store = inject(Store);
	private readonly dialogs = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);
	private readonly destroyRef = inject(DestroyRef);

	/** Asks for the list again: `quiet` keeps the one on screen until the answer is there. */
	private readonly reload$ = new Subject<{ quiet: boolean }>();

	protected readonly NEVER = SequenceResetPolicy.NEVER;

	readonly view = signal<NumberingView>('loading');
	readonly series = signal<ISequence[]>([]);
	/** The API answered series, all of them of other organizations: the access token may be for another one. */
	readonly onlyElsewhere = signal(false);
	readonly keyFilter = signal('');
	private readonly channelNames = signal(NO_CHANNELS);
	/** The moment the list was read: it decides which series restart with their next document. */
	private readonly readAt = signal(new Date());

	readonly canEdit = toSignal(
		this.store.userRolePermissions$.pipe(map(() => this.store.hasPermission(PermissionsEnum.SEQUENCES_EDIT))),
		{ initialValue: false }
	);

	readonly rows = computed(() =>
		withKeyPrefix(this.series(), this.keyFilter()).map((series) => {
			const nextValue = nextValueOf(series, this.readAt());
			return {
				series,
				...configurationOf(series),
				nextValue,
				nextNumber: formatNumber(series, nextValue),
				restartDue: isRestartDue(series, this.readAt()),
				channelName: series.channelId ? this.channelNames().get(series.channelId) : undefined
			};
		})
	);

	constructor() {
		const { featureOrganizations$, featureTenant$, featureToggles$ } = this.store;
		/** `undefined` until the app has chosen one after a reload, `null` when there is none to choose. */
		const organization$ = this.store.selectedOrganization$ as Observable<IOrganization | null | undefined>;

		combineLatest([organization$, featureOrganizations$, featureTenant$, featureToggles$])
			.pipe(
				map(([organization]) => ({
					organizationId: organization && organization.id,
					enabled: this.store.hasFeatureEnabled(BUSINESS_DOCUMENTS_FEATURE)
				})),
				distinctUntilChanged(
					(one, other) => one.organizationId === other.organizationId && one.enabled === other.enabled
				),
				// Nothing of the organization before stays on screen, nor does an answer for it still on its way.
				tap(({ enabled, organizationId }) => {
					this.series.set([]);
					this.channelNames.set(NO_CHANNELS);
					// The switches of an organization arrive with it, so nothing is said about them before.
					if (organizationId === undefined) this.view.set('loading');
					else if (!enabled) this.view.set('off');
					else this.view.set(organizationId ? 'loading' : 'no-organization');
				}),
				switchMap(({ enabled, organizationId }) =>
					enabled && organizationId
						? merge(
								this.load(organizationId, false),
								this.reload$.pipe(switchMap(({ quiet }) => this.load(organizationId, quiet)))
							)
						: EMPTY
				),
				takeUntilDestroyed()
			)
			.subscribe();
	}

	retry(): void {
		this.view.set('loading');
		this.reload$.next({ quiet: false });
	}

	open(series: ISequence, action: SeriesAction): void {
		this.dialogs
			.open(SeriesDialogComponent, {
				context: { series, action },
				closeOnBackdropClick: false,
				// The dialog closes on Escape by itself, but not while it saves.
				closeOnEsc: false
			})
			.onClose.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((saved?: ISequence) => {
				if (saved) {
					this.series.update((all) => all.map((one) => (one.id === saved.id ? saved : one)));
					this.toastr.success('BUSINESS_DOCUMENTS.NUMBERING.SAVED', { key: saved.key });
				}
				// Saved or not: documents may have taken numbers while the dialog was open.
				this.reload$.next({ quiet: true });
			});
	}

	private load(organizationId: ID, quiet: boolean) {
		return this.api.list().pipe(
			map((reached) => {
				const series = reached.filter((one) => one.organizationId === organizationId);
				this.readAt.set(new Date());
				this.series.set(series);
				this.onlyElsewhere.set(!series.length && reached.length > 0);
				this.view.set('ready');
				return series;
			}),
			switchMap((series) => this.loadChannelNames(series)),
			catchError((error) => {
				if (!quiet) this.view.set(error?.status === 403 ? 'forbidden' : 'error');
				return EMPTY;
			})
		);
	}

	/** The names of the channels, only where a series belongs to one and the user may see channels. */
	private loadChannelNames(series: readonly ISequence[]) {
		const isNeeded =
			series.some(({ channelId }) => !!channelId) && this.store.hasPermission(PermissionsEnum.CHANNELS_VIEW);
		if (!isNeeded) return EMPTY;
		return this.api.channelNames().pipe(
			tap((names) => this.channelNames.set(names)),
			// Without the names the rows still say that they belong to one channel.
			catchError(() => EMPTY)
		);
	}
}
