import { JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbDialogService, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { DeadLetterStatus, ID } from '@gauzy/contracts';
import { ADMIN_PAGE_SIZE, DEAD_LETTER_REASON_MAX_LENGTH } from '../../admin-console-ui.constants';
import { consoleRead } from '../../common/console-read';
import { changeRefusalKey } from '../../common/console-refusal';
import { deadLetterTone } from '../../common/console-status';
import { startOfDay, startOfNextDay } from '../../common/day-range';
import { IPageAt, readPageOrLast } from '../../common/last-page';
import {
	IConsoleBulkResult,
	IConsoleDeadLetter,
	IConsoleDeadLetterDetail,
	IConsoleDeadLettersQuery
} from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService } from '../../services/admin-format.service';
import { askAdminAction } from '../shared/admin-action-dialog.component';
import { AdminInactiveDirective } from '../shared/admin-inactive.directive';
import { AdminNoticeComponent } from '../shared/admin-notice.component';
import { AdminPagerComponent } from '../shared/admin-pager.component';
import { AdminStatusComponent } from '../shared/admin-status.component';

/** What the last replay or discard did, shown until the next one. */
interface IBulkOutcome {
	doneKey: string;
	done: string;
	refused: { name: string; reasonKey: string }[];
}

/**
 * Failed jobs: the ones that used up their attempts and wait for a person. A new one can be replayed, which puts it
 * back on its queue once, or discarded with a reason; one already decided on stays listed and says what became of it.
 */
@Component({
	selector: 'ngx-admin-dead-letters',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		AdminInactiveDirective,
		AdminNoticeComponent,
		AdminPagerComponent,
		AdminStatusComponent,
		FormsModule,
		JsonPipe,
		NbButtonModule,
		NbInputModule,
		NbSelectModule,
		TranslatePipe
	],
	templateUrl: './admin-dead-letters.component.html',
	styleUrl: './admin-dead-letters.component.scss'
})
export class AdminDeadLettersComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	protected readonly access = inject(AdminConsoleAccessService);
	private readonly dialogs = inject(NbDialogService);
	protected readonly format = inject(AdminFormatService);

	protected readonly pageSize = ADMIN_PAGE_SIZE;
	protected readonly statuses = Object.values(DeadLetterStatus);
	protected readonly tone = deadLetterTone;

	protected readonly read = consoleRead<IPageAt<IConsoleDeadLetter>>();
	protected readonly detailRead = consoleRead<IConsoleDeadLetterDetail>();

	/** The ones nobody decided on yet, until another state is asked for. */
	protected readonly status = signal<DeadLetterStatus | ''>(DeadLetterStatus.NEW);
	protected readonly queueName = signal('');
	protected readonly jobName = signal('');
	protected readonly from = signal('');
	protected readonly to = signal('');
	/** The filters the list was last asked with: what is typed counts once it is applied, not on the next page. */
	private readonly applied = signal(this.typedFilters());
	/** The page asked for; the one on screen says its own offset. */
	private readonly offset = signal(0);

	protected readonly openId = signal<ID | null>(null);
	protected readonly outcome = signal<IBulkOutcome | null>(null);
	private readonly picked = signal<ReadonlySet<ID>>(new Set());

	/** The letters of the page a replay or a discard can take: only a new one. */
	protected readonly selectable = computed(() =>
		(this.read.answer()?.items ?? []).filter((letter) => letter.status === DeadLetterStatus.NEW)
	);
	/** The selection, as the page shows it: a letter that left the page is not acted on unseen. */
	protected readonly selected = computed(() => this.selectable().filter((letter) => this.picked().has(letter.id)));
	protected readonly allSelected = computed(
		() => this.selectable().length > 0 && this.selected().length === this.selectable().length
	);

	/** Whether the list is narrowed beyond what it opens with. */
	protected readonly hasFilters = computed(() => {
		const { status, queueName, jobName, failedAfter, failedBefore } = this.applied();
		return status !== DeadLetterStatus.NEW || !!(queueName || jobName || failedAfter || failedBefore);
	});

	ngOnInit(): void {
		this.load();
	}

	load(): void {
		this.closeDetails();
		const filters = this.applied();
		this.read.start(
			readPageOrLast(
				(offset) => this.api.deadLetters({ ...filters, limit: this.pageSize, offset }),
				this.offset(),
				this.pageSize,
				(offset) => this.offset.set(offset)
			),
			this.access.noteOutcome
		);
	}

	protected applyFilters(): void {
		this.applied.set(this.typedFilters());
		this.goTo(0);
	}

	protected clearFilters(): void {
		this.status.set(DeadLetterStatus.NEW);
		this.queueName.set('');
		this.jobName.set('');
		this.from.set('');
		this.to.set('');
		this.applyFilters();
	}

	/** Another page, or another filter: the selection was made on rows that are gone. */
	protected goTo(offset: number): void {
		this.offset.set(offset);
		this.picked.set(new Set());
		this.load();
	}

	protected isPicked(letter: IConsoleDeadLetter): boolean {
		return this.picked().has(letter.id);
	}

	protected pick(letter: IConsoleDeadLetter, picked: boolean): void {
		this.picked.update((ids) => {
			const next = new Set(ids);
			if (picked) next.add(letter.id);
			else next.delete(letter.id);
			return next;
		});
	}

	protected pickAll(picked: boolean): void {
		this.picked.set(new Set(picked ? this.selectable().map((letter) => letter.id) : []));
	}

	protected toggle(letter: IConsoleDeadLetter): void {
		if (this.openId() === letter.id) {
			this.closeDetails();
			return;
		}
		this.openId.set(letter.id);
		this.detailRead.clear();
		this.loadDetails(letter.id);
	}

	protected loadDetails(id: ID): void {
		this.detailRead.start(this.api.deadLetter(id), this.access.noteOutcome);
	}

	protected hasContent(value: IConsoleDeadLetterDetail['payload']): boolean {
		return typeof value === 'string' ? !!value : !!value && Object.keys(value).length > 0;
	}

	protected replay(): void {
		const letters = this.selected();
		if (!letters.length) return;
		const ids = letters.map((letter) => letter.id);
		askAdminAction<IConsoleBulkResult>(this.dialogs, {
			titleKey: 'ADMIN_CONSOLE.DEAD_LETTERS.REPLAY_TITLE',
			messageKey: 'ADMIN_CONSOLE.DEAD_LETTERS.REPLAY_MESSAGE',
			params: { total: this.format.number(ids.length) },
			confirmKey: 'ADMIN_CONSOLE.DEAD_LETTERS.REPLAY',
			submit: () => this.api.replayDeadLetters(ids),
			done: (result) => this.finish(letters, result, 'ADMIN_CONSOLE.DEAD_LETTERS.REPLAYED_COUNT'),
			refused: () => this.load()
		});
	}

	protected discard(): void {
		const letters = this.selected();
		if (!letters.length) return;
		const ids = letters.map((letter) => letter.id);
		askAdminAction<IConsoleBulkResult>(this.dialogs, {
			titleKey: 'ADMIN_CONSOLE.DEAD_LETTERS.DISCARD_TITLE',
			messageKey: 'ADMIN_CONSOLE.DEAD_LETTERS.DISCARD_MESSAGE',
			params: { total: this.format.number(ids.length) },
			confirmKey: 'ADMIN_CONSOLE.DEAD_LETTERS.DISCARD',
			danger: true,
			reasonMaxLength: DEAD_LETTER_REASON_MAX_LENGTH,
			submit: (reason) => this.api.discardDeadLetters(ids, reason),
			done: (result) => this.finish(letters, result, 'ADMIN_CONSOLE.DEAD_LETTERS.DISCARDED_COUNT'),
			refused: () => this.load()
		});
	}

	/** What became of the selection. The refused ones stay selected, so they can be tried again or discarded. */
	private finish(letters: IConsoleDeadLetter[], result: IConsoleBulkResult, doneKey: string): void {
		const byId = new Map(letters.map((letter) => [letter.id, letter]));
		this.outcome.set({
			doneKey,
			done: this.format.number(result.succeededCount),
			refused: result.failed.map((failure) => ({
				name: byId.get(failure.id ?? '')?.jobName ?? failure.id ?? '',
				reasonKey: changeRefusalKey(failure.code)
			}))
		});
		this.picked.set(new Set(result.failed.map((failure) => failure.id ?? '').filter(Boolean)));
		this.load();
	}

	private typedFilters(): Omit<IConsoleDeadLettersQuery, 'limit' | 'offset'> {
		return {
			status: this.status() || null,
			queueName: this.queueName().trim(),
			jobName: this.jobName().trim(),
			failedAfter: startOfDay(this.from()),
			// The API leaves this instant out, unlike the last one of the run history.
			failedBefore: startOfNextDay(this.to())
		};
	}

	private closeDetails(): void {
		this.openId.set(null);
		this.detailRead.clear();
	}
}
