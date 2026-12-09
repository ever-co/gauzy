import { ChangeDetectorRef, DestroyRef, Directive, HostListener, inject, OnDestroy, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { combineLatest, firstValueFrom } from 'rxjs';
import { distinctUntilChanged, filter, map } from 'rxjs/operators';
import { ID, IOrganization, PermissionsEnum } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { IRecordViewScope, RecordViewPageState, recordViewPageStateOf } from '@gauzy/ui-core/shared';
import { GoalDeleteConfirmComponent } from '../goals/delete-confirm/delete-confirm.component';

/** Where the goal settings are listed. */
export const GOAL_SETTINGS_LINK = '/pages/goals/settings';

/** The `data` key a page's route states the i18n key of its tab title under. */
export const TITLE_KEY = 'titleKey';

/** The records either side of one, in the order they are listed. */
export function neighboursOf<T extends { id?: ID }>(id: ID, records: T[]): { previous: T | null; next: T | null } {
	const index = records.findIndex((record) => record.id === id);
	return {
		previous: index > 0 ? records[index - 1] : null,
		next: index >= 0 ? records[index + 1] ?? null : null
	};
}

/**
 * A record of the goal settings on its own page: reads it with the others of its organization, steps between them,
 * and takes it off the list.
 *
 * Keys, when no field, dialog or menu has the focus: E edits, C copies the link, J / K open the next / previous
 * record.
 *
 * Like the list, the page belongs to the organization selected in the header: a record of another organization
 * reads "not found", and switching the organization reloads the page.
 */
@Directive()
export abstract class GoalSettingsRecordPage<T extends { id?: ID; name: string }> implements OnInit, OnDestroy {
	protected readonly route = inject(ActivatedRoute);
	protected readonly router = inject(Router);
	protected readonly dialogService = inject(NbDialogService);
	protected readonly toastrService = inject(ToastrService);
	protected readonly translateService = inject(TranslateService);
	protected readonly store = inject(Store);
	protected readonly cdr = inject(ChangeDetectorRef);
	private readonly destroyRef = inject(DestroyRef);
	private readonly titleService = inject(Title);
	/**
	 * The tab title of the page the viewer came from: the route's own is set after this page is created, and a page
	 * without a title of its own would leave it there.
	 */
	private readonly previousTitle = this.titleService.getTitle();

	readonly backLink = GOAL_SETTINGS_LINK;

	record: T | null = null;
	state: RecordViewPageState = 'loading';
	/** An archive or a delete is being saved: the actions wait for it. */
	busy = false;
	/** What the record holds is being read again, after a read that failed. */
	reloading = false;
	/** The records either side of this one, as `read` orders them. */
	previous: T | null = null;
	next: T | null = null;

	protected organization: IOrganization = null;
	/** The organization's records, this one among them. */
	protected records: T[] = [];
	private recordId: ID = null;
	/** Bumped by every load; a load that is no longer the latest one when it answers is discarded. */
	private loadSequence = 0;

	/** The part of the page's path before the record's id, under the settings. */
	protected abstract readonly path: string;

	/**
	 * Reads the organization's records.
	 *
	 * @param id The one the page is about.
	 */
	protected abstract read(scope: IRecordViewScope, id: ID): Promise<T[]>;

	/** Works out what the page shows of the record, in the viewer's language. */
	protected abstract describe(record: T): void;

	abstract edit(): Promise<void>;

	/** Every write of the settings' APIs asks for it. */
	get canEdit(): boolean {
		return this.store.hasPermission(PermissionsEnum.GOALS_EDIT);
	}

	ngOnInit(): void {
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id')),
			filter((id): id is string => !!id),
			distinctUntilChanged()
		);
		const organization$ = this.store.selectedOrganization$.pipe(
			filter((organization: IOrganization) => !!organization?.id),
			distinctUntilChanged((a: IOrganization, b: IOrganization) => a.id === b.id)
		);
		combineLatest([id$, organization$])
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe(([id, organization]) => {
				this.recordId = id;
				this.organization = organization;
				void this.load();
			});
		// The values are written in the viewer's number format, and the router sets the title on a navigation only.
		this.translateService.onLangChange.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
			const titleKey = this.route.snapshot.data[TITLE_KEY];
			if (titleKey) {
				this.titleService.setTitle(this.translateService.instant(titleKey));
			}
			this.show(this.record, this.records);
			this.cdr.markForCheck();
		});
	}

	ngOnDestroy(): void {
		this.loadSequence++;
		this.titleService.setTitle(this.previousTitle);
	}

	/**
	 * Loads (or reloads) the record the URL names, with the others of its organization.
	 *
	 * @param keep Keep the record on screen while it is read again, after a change made here.
	 */
	async load(keep = false): Promise<void> {
		const id = this.recordId;
		const organization = this.organization;
		if (!id || !organization) {
			return;
		}
		const sequence = ++this.loadSequence;
		if (!keep) {
			// Nothing of the previous record stays on screen while this one loads or if it fails.
			this.show(null, []);
			this.state = 'loading';
			this.cdr.markForCheck();
		}
		try {
			const scope = { organizationId: organization.id, tenantId: organization.tenantId };
			const records = await this.read(scope, id);
			if (sequence !== this.loadSequence) {
				return; // a newer navigation or organization switch owns the page
			}
			const record = records.find((item) => item.id === id);
			if (!record) {
				throw { status: 404 };
			}
			this.show(record, records);
			this.state = 'ready';
		} catch (error) {
			if (sequence !== this.loadSequence) {
				return;
			}
			this.show(null, []);
			this.state = recordViewPageStateOf(error);
		} finally {
			this.cdr.markForCheck();
		}
	}

	/** Reads what the record holds again after it could not be, keeping the record on the page. */
	async reload(): Promise<void> {
		if (this.reloading) {
			return;
		}
		this.reloading = true;
		try {
			await this.load(true);
		} finally {
			this.reloading = false;
			this.cdr.markForCheck();
		}
	}

	/** The page's keys; none while the viewer types, or while a dialog or a menu is open. */
	@HostListener('document:keydown', ['$event'])
	onKeydown(event: KeyboardEvent): void {
		if (
			!this.record ||
			this.busy ||
			event.defaultPrevented ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.shiftKey
		) {
			return;
		}
		const target = event.target as HTMLElement | null;
		if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
			return;
		}
		if (document.querySelector('.cdk-overlay-backdrop')) {
			return;
		}
		switch ((event.key || '').toLowerCase()) {
			case 'e':
				if (this.canEdit) {
					event.preventDefault();
					void this.edit();
				}
				break;
			case 'c':
				event.preventDefault();
				void this.copyLink();
				break;
			case 'j':
				event.preventDefault();
				this.open(this.next);
				break;
			case 'k':
				event.preventDefault();
				this.open(this.previous);
				break;
		}
	}

	/** The link of a record: its own page. */
	recordLink(id: ID): string[] {
		return [GOAL_SETTINGS_LINK, this.path, id];
	}

	/** Opens another record's page: the previous or the next one. */
	open(record: T | null): void {
		if (record) {
			void this.router.navigate(this.recordLink(record.id));
		}
	}

	/** Copies the page's address, to paste in a chat or a ticket. */
	async copyLink(): Promise<void> {
		if (!this.record) {
			return;
		}
		const path = this.router.serializeUrl(this.router.createUrlTree(this.recordLink(this.record.id)));
		const { origin, pathname, hash } = window.location;
		// The app routes by the hash (`/#/pages/…`); the link keeps to it.
		const url = hash.startsWith('#/') ? `${origin}${pathname}#${path}` : `${origin}${path}`;
		try {
			await navigator.clipboard.writeText(url);
			this.toastrService.success('EXPENSE_VIEW.LINK_COPIED');
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	/** Asks before a delete. False too when the page was left meanwhile: the answer was about a record that is gone. */
	protected confirmDelete(title: string, message: string): Promise<boolean> {
		return this.confirm(title, message, 'delete');
	}

	/** Asks before an archive, as `confirmDelete` does before a delete. */
	protected confirmArchive(title: string): Promise<boolean> {
		return this.confirm(title, 'GOALS_PAGE.SETTINGS.ARCHIVE_CONFIRMATION', 'archive');
	}

	private async confirm(title: string, message: string, action: 'delete' | 'archive'): Promise<boolean> {
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				compact: true,
				data: {
					title: this.translateService.instant(title),
					message: this.translateService.instant(message, { name: this.record?.name }),
					action
				}
			},
			closeOnBackdropClick: true
		});
		return (await firstValueFrom(dialog.onClose)) === 'yes' && isCurrent();
	}

	/**
	 * Runs a write that takes the record off the list, then goes back to it, unless the page was left meanwhile.
	 *
	 * @param write Answers `false` when it left the record where it is.
	 */
	protected async remove(write: () => Promise<unknown>): Promise<void> {
		const isCurrent = this.currentLoad();
		this.setBusy(true);
		try {
			if ((await write()) !== false && isCurrent()) {
				await this.router.navigateByUrl(GOAL_SETTINGS_LINK);
			}
		} catch (error) {
			this.toastrService.danger(error);
		} finally {
			this.setBusy(false);
		}
	}

	/** Tells, after a wait, whether the page still shows what it did before it. */
	protected currentLoad(): () => boolean {
		const sequence = this.loadSequence;
		return () => sequence === this.loadSequence;
	}

	private setBusy(busy: boolean): void {
		this.busy = busy;
		this.cdr.markForCheck();
	}

	private show(record: T | null, records: T[]): void {
		this.record = record;
		this.records = records;
		if (record) {
			const { previous, next } = neighboursOf(record.id, records);
			this.previous = previous;
			this.next = next;
			this.describe(record);
		}
	}
}
