import { Injectable } from '@angular/core';
import { ID } from '@gauzy/contracts';
import { ListRefresh } from '../../services/list-refresh.service';
import { IListReadOptions } from '../../time-tracker/time-tracker.service';
import { SelectorService } from './selector.service';

/** The API answers at most this many entries at once (`PaginationQueryDTO`). */
const MAX_ENTRIES_READ = 100;

/** What a list is narrowed to beside the timer's own choices: a search, or what a dialog filters by. */
export interface ISelectorLoadOptions {
	searchTerm?: string;
	[filter: string]: ID;
}

/** Which entries of the list a read asks for: `skip` is the number of the page, counted from 1. */
export interface ISelectorPage {
	skip: number;
	take: number;
}

/** Entries read, with the number of all there are. */
export interface ISelectorEntries<T> {
	data: T[];
	total: number;
}

/**
 * A selector whose list is also read again in the background (`ListRefresh`). Such a read shows no spinner and no
 * error message, and keeps what the user is doing: the entry selected, the search, and the pages loaded.
 */
@Injectable()
export abstract class RefreshingSelectorService<T> extends SelectorService<T> {
	private readonly listRefresh = new ListRefresh(
		() => this.readAgain(),
		() => this.isOffline
	);

	/** What the list shown was loaded with, for its next pages and its background reads. */
	private options: ISelectorLoadOptions = {};

	public abstract override load(options?: ISelectorLoadOptions): Promise<void>;

	protected abstract get isOffline(): boolean;

	/** What a read asks the server for, beside the page: the organization, the timer's choices, and `options`. */
	protected abstract requestFor(options: ISelectorLoadOptions): object;

	/** Reads entries. `null` when the list no longer wants them (`isCurrent`). */
	protected abstract read(
		options: ISelectorLoadOptions,
		page: ISelectorPage,
		isCurrent: () => boolean,
		readOptions?: IListReadOptions
	): Promise<ISelectorEntries<T> | null>;

	/** The list opened, or the window gained focus: its entries are read again, at most once every 30 seconds. */
	public refreshInBackground(): void {
		this.listRefresh.request();
	}

	/** The selector is gone, and with it a search typed there or a dialog's filter: the list is the timer's own again. */
	public endNarrowing(): void {
		if (Object.values(this.options).some(Boolean)) {
			this.options = {};
			this.refreshInBackground();
		}
	}

	public override resetPage(): void {
		this.options = {};
		super.resetPage();
	}

	/** A load of the list starts. Without `options` (the next page), it goes on with what the list was loaded with. */
	protected startLoad(options?: ISelectorLoadOptions): ISelectorLoadOptions {
		this.options = options ?? this.options;
		this.listRefresh.wasRead();
		return this.options;
	}

	/** Reads the pages shown again, in one request, and puts them in the list if it is still the one asked for. */
	private async readAgain(): Promise<void> {
		const { page, limit } = this.selectorQuery;
		const take = Math.min(page, Math.floor(MAX_ENTRIES_READ / limit)) * limit;
		const isCurrent = this.requests.start(() => JSON.stringify(this.requestFor(this.options)));
		const entries = await this.read(this.options, { skip: 1, take }, isCurrent, { background: true });
		if (entries) {
			this.selectorStore.updateRead(entries, take);
			this.selectorStore.setError(null);
		}
	}
}
