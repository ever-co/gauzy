import { computed, DestroyRef, Directive, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
	catchError,
	distinctUntilChanged,
	EMPTY,
	filter,
	finalize,
	last,
	Observable,
	of,
	Subject,
	Subscription,
	switchMap
} from 'rxjs';
import { ID, IOrganization, PermissionsEnum } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { ITaxScope, TaxApiService, TaxInput, TaxResource } from '../services/tax-api.service';
import { changedMembers } from '../tax-drafts';
import { isForbidden, refusalText, TaxPageView, viewOfLoadError } from '../tax-errors';
import { ITaxRecord } from '../tax-ui.models';

/** The list a page can do without: empty when the user may not read it, any other failure is the page's. */
export function readable<T>(list: Observable<T[]>): Observable<T[]> {
	return list.pipe(
		catchError((error: unknown) => {
			if (isForbidden(error)) return of([] as T[]);
			throw error;
		})
	);
}

/**
 * What the three lists do alike: read the records of the selected organization, open one in its editor, save, delete
 * and restore. A page says how its records are read, turned into a draft and written.
 */
@Directive()
export abstract class TaxListPage<T extends ITaxRecord, D extends { id: ID | null }> implements OnInit {
	protected readonly api = inject(TaxApiService);
	private readonly store = inject(Store);
	private readonly toastr = inject(ToastrService);
	private readonly destroyRef = inject(DestroyRef);

	protected abstract readonly resource: TaxResource<T>;
	protected abstract readonly editPermission: PermissionsEnum;

	readonly view = signal<TaxPageView>('loading');
	readonly canEdit = signal(false);
	readonly records = signal<T[]>([]);
	readonly showDeleted = signal(false);
	/** The record in the editor, or a new one. */
	readonly editing = signal<D | null>(null);
	readonly saving = signal(false);
	/** The record a request is out for. */
	readonly busyId = signal<ID | null>(null);
	/** Why the last action was refused: the API's reason or a translation key. */
	readonly failure = signal<string | null>(null);

	readonly live = computed(() => this.records().filter((record) => !record.deletedAt));
	readonly hasDeleted = computed(() => this.records().length > this.live().length);
	/** The rows of the list, by name; the deleted ones last. */
	readonly rows = computed(() => {
		const shown = this.showDeleted() ? this.records() : this.live();
		return [...shown].sort(
			(left, right) => Number(!!left.deletedAt) - Number(!!right.deletedAt) || left.name.localeCompare(right.name)
		);
	});

	protected scope!: ITaxScope;
	/** The record in the editor as it stands in the API: an edit writes what differs from it. */
	protected stored!: D;
	/** Reads the page: with its loading state, or in place after a change. */
	private readonly read$ = new Subject<{ inPlace: boolean }>();
	private opening?: Subscription;
	/** A refused save may have written its first request, so the list is read again when the editor closes. */
	private stale = false;

	/** Every record of the page, the deleted ones too. */
	protected abstract read(scope: ITaxScope): Observable<T[]>;

	/** The editor's draft of a record, or of a new one. */
	protected abstract draftOf(record?: T): Observable<D>;

	/** Writes a draft for the organization it was opened in, in as many requests as it takes. */
	protected abstract write(draft: D, scope: ITaxScope): Observable<unknown>;

	ngOnInit(): void {
		this.read$
			.pipe(
				switchMap(({ inPlace }) => {
					if (!inPlace) this.view.set('loading');
					return this.read(this.scope).pipe(
						catchError((error: unknown) => {
							if (inPlace) this.failure.set('TAX_ENGINE.COMMON.LOAD_FAILED');
							else this.view.set(viewOfLoadError(error));
							return EMPTY;
						})
					);
				}),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((records) => {
				this.records.set(records);
				this.view.set('ready');
			});

		this.store.selectedOrganization$
			.pipe(
				filter(
					(organization: IOrganization | null | undefined): organization is IOrganization =>
						!!organization?.id
				),
				distinctUntilChanged((left, right) => left.id === right.id),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe(({ id, tenantId }) => {
				this.opening?.unsubscribe();
				this.scope = { organizationId: id as ID, tenantId: (tenantId ?? this.store.user?.tenantId) as ID };
				this.canEdit.set(this.store.hasPermission(this.editPermission));
				this.busyId.set(null);
				this.stale = false;
				this.close();
				this.reload();
			});
	}

	reload(): void {
		this.read$.next({ inPlace: false });
	}

	/** Opens the editor for a record, or for a new one. */
	open(record?: T): void {
		this.failure.set(null);
		this.busyId.set(record?.id ?? null);
		this.opening?.unsubscribe();
		this.opening = this.draftOf(record)
			.pipe(
				finalize(() => this.busyId.set(null)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: (draft) => {
					this.stored = draft;
					this.editing.set(draft);
				},
				error: (error: unknown) => this.failure.set(refusalText(error, 'TAX_ENGINE.COMMON.LOAD_FAILED'))
			});
	}

	close(): void {
		this.failure.set(null);
		this.editing.set(null);
		if (this.stale) this.read$.next({ inPlace: true });
		this.stale = false;
	}

	/** Leaving the page does not cancel a save: a rate and its parts are two requests. */
	save(draft: D): void {
		if (this.saving() || !this.canEdit()) return;
		const { scope } = this;
		this.failure.set(null);
		this.saving.set(true);
		this.write(draft, scope)
			.pipe(
				last(undefined, null),
				finalize(() => this.saving.set(false))
			)
			.subscribe({
				next: () => {
					this.toastr.success('TAX_ENGINE.COMMON.SAVED');
					if (scope !== this.scope) return;
					this.stale = true;
					this.close();
				},
				error: (error: unknown) => {
					if (scope !== this.scope) return;
					this.stale = true;
					this.failure.set(refusalText(error, 'TAX_ENGINE.COMMON.SAVE_FAILED'));
				}
			});
	}

	remove(record: T): void {
		this.act(record, this.resource.remove(record.id as ID), 'TAX_ENGINE.COMMON.DELETED');
	}

	recover(record: T): void {
		const obstacle = this.recoveryObstacle(record);
		if (obstacle) this.failure.set(obstacle);
		else this.act(record, this.resource.recover(record.id as ID), 'TAX_ENGINE.COMMON.RECOVERED');
	}

	/** What a live record already holds and a restored one would hold too, as a translation key. */
	protected recoveryObstacle(record: T): string | null {
		const taken = this.live().some((other) => !!record.code && other.code === record.code);
		return taken ? 'TAX_ENGINE.ERRORS.CODE_TAKEN' : null;
	}

	/** Writes what an edit changed; nothing when it changed nothing. */
	protected amend(id: ID, scope: ITaxScope, before: TaxInput<T>, after: TaxInput<T>): Observable<unknown> {
		const changes = changedMembers(before, after);
		return Object.keys(changes).length ? this.resource.update(id, scope, changes) : EMPTY;
	}

	/** Notes what a save has written so far, unless the user has moved on to another organization. */
	protected noteWritten(scope: ITaxScope, written: Partial<D>): void {
		if (scope === this.scope) this.stored = { ...this.stored, ...written };
	}

	/** Once a record exists the editor is about that record, so a repeated save does not create it twice. */
	protected noteCreated(scope: ITaxScope, draft: D, stored: D): void {
		if (scope !== this.scope) return;
		this.stored = stored;
		this.editing.set(draft);
	}

	private act(record: T, request: Observable<unknown>, done: string): void {
		if (this.busyId() || !this.canEdit()) return;
		this.failure.set(null);
		this.busyId.set(record.id as ID);
		request
			.pipe(
				finalize(() => this.busyId.set(null)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: () => {
					this.toastr.success(done);
					this.read$.next({ inPlace: true });
				},
				error: (error: unknown) => this.failure.set(refusalText(error, 'TAX_ENGINE.COMMON.SAVE_FAILED'))
			});
	}
}
