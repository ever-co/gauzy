import { Injectable } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { messageOf } from '../schedule/repeating-pass';
import { AdminErrorGroup } from './admin-error-group.entity';
import { AdminErrorGroupService, IAdminErrorGroupIncrement } from './admin-error-group.service';
import { AdminErrorOccurrenceService } from './admin-error-occurrence.service';
import { IAdminErrorOccurrenceDraft } from './admin-errors.types';

/** The drafts of one group, in the order they came. */
function byFingerprint(drafts: readonly IAdminErrorOccurrenceDraft[]): IAdminErrorOccurrenceDraft[][] {
	const batches = new Map<string, IAdminErrorOccurrenceDraft[]>();
	for (const draft of drafts) {
		const batch = batches.get(draft.group.fingerprint) ?? [];
		batch.push(draft);
		batches.set(draft.group.fingerprint, batch);
	}
	return [...batches.values()];
}

function timeOf(draft: IAdminErrorOccurrenceDraft): number {
	return new Date(draft.occurrence.occurredAt).getTime();
}

function distinct<T>(values: readonly (T | null | undefined)[]): T[] {
	const present = values.filter((value): value is T => value !== null && value !== undefined);
	return [...new Set(present)];
}

/** How many batches whose counts could not be added are kept for a later write; past that the oldest are dropped. */
const OWED_COUNTS_KEPT = 1_000;

/** What a batch of occurrences adds to its group, its tenants aside: they are counted when the counts are added. */
type IWrittenCounts = Omit<IAdminErrorGroupIncrement, 'tenantsCounted'>;

/** The counts of occurrences stored in a group, to add to it. */
interface ICountsToAdd {
	readonly group: AdminErrorGroup;
	readonly written: IWrittenCounts;
	readonly reachesNewTenant: boolean;
}

/** What a batch of occurrences adds to its group. */
function countsOf(written: readonly IAdminErrorOccurrenceDraft[]): IWrittenCounts {
	const times = written.map(timeOf);
	return {
		count: written.length,
		firstSeenAt: new Date(Math.min(...times)),
		lastSeenAt: new Date(Math.max(...times)),
		releases: distinct(written.map((draft) => draft.occurrence.release))
	};
}

/** The id the occurrence's source gives it: a failed run or a dead letter has one, an HTTP error none. */
function ownIdOf(draft: IAdminErrorOccurrenceDraft): ID | null {
	return draft.occurrence.id ?? null;
}

/**
 * Writes the occurrences the flush takes from the buffer, and keeps their groups' counts.
 *
 * Per group: the group is read, or created on its first occurrence; the occurrences are inserted; then their count,
 * first and last seen and releases are added to the group, and its tenants are counted again when the batch reached a
 * new one. An occurrence of a failed run or a dead letter carries the id its source gives it, so one another process
 * or an earlier pass stored is skipped and counted once.
 *
 * A group that cannot be written does not hold the others: its occurrences are left out, and the error names it once
 * every other group is written. The counts of occurrences stored before a failure are added all the same, and those
 * that could not be added are kept in this process and added again at the start of the next write.
 */
@Injectable()
export class AdminErrorLogWriter {
	private countsOwed: ICountsToAdd[] = [];

	constructor(
		private readonly groups: AdminErrorGroupService,
		private readonly occurrences: AdminErrorOccurrenceService
	) {}

	/**
	 * @param drafts The occurrences, scrubbed and fingerprinted.
	 * @throws Error naming the groups whose occurrences were not written.
	 */
	async write(drafts: readonly IAdminErrorOccurrenceDraft[]): Promise<void> {
		const failures: string[] = [];
		await this.addOwedCounts(failures);
		for (const batch of byFingerprint(drafts)) {
			try {
				await this.writeGroup(batch);
			} catch (error) {
				failures.push(`${batch.length} of "${batch[0].group.errorType}" (${messageOf(error)})`);
			}
		}
		if (failures.length > 0) {
			throw new Error(`error occurrences were not written: ${failures.join('; ')}`);
		}
	}

	private async writeGroup(batch: IAdminErrorOccurrenceDraft[]): Promise<void> {
		const firstSeenAt = new Date(Math.min(...batch.map(timeOf)));
		const group = await this.groups.findOrCreate(batch[0].group, firstSeenAt);
		const fresh = await this.withoutStored(batch);
		if (fresh.length === 0) {
			return;
		}
		const reachesNewTenant = await this.reachesNewTenant(group, fresh);
		const written: IAdminErrorOccurrenceDraft[] = [];
		try {
			await this.insert(group.id, fresh, written);
		} finally {
			if (written.length > 0) {
				await this.addCounts({ group, written: countsOf(written), reachesNewTenant });
			}
		}
	}

	/** Adds the counts to the group, or keeps them for the next write when they cannot be added. */
	private async addCounts(counts: ICountsToAdd): Promise<void> {
		try {
			const tenantsCounted = await this.tenantsCountedAfter(counts.group.id, counts.reachesNewTenant);
			await this.groups.addOccurrences(counts.group, { ...counts.written, tenantsCounted });
		} catch (error) {
			this.owe(counts);
			throw error;
		}
	}

	private owe(counts: ICountsToAdd): void {
		this.countsOwed.push(counts);
		if (this.countsOwed.length > OWED_COUNTS_KEPT) {
			this.countsOwed.shift();
		}
	}

	/** Adds the counts an earlier write could not add; those that fail again stay owed and are named. */
	private async addOwedCounts(failures: string[]): Promise<void> {
		const owed = this.countsOwed;
		this.countsOwed = [];
		for (const counts of owed) {
			try {
				await this.addCounts(counts);
			} catch (error) {
				failures.push(
					`the counts of ${counts.written.count} of "${counts.group.errorType}" (${messageOf(error)})`
				);
			}
		}
	}

	/** The drafts whose source id no stored occurrence has. */
	private async withoutStored(batch: IAdminErrorOccurrenceDraft[]): Promise<IAdminErrorOccurrenceDraft[]> {
		const stored = await this.occurrences.storedIds(distinct(batch.map(ownIdOf)));
		return batch.filter((draft) => {
			const id = ownIdOf(draft);
			return id === null || !stored.has(id);
		});
	}

	/** Whether the batch has a tenant with no occurrence of the group yet. */
	private async reachesNewTenant(group: AdminErrorGroup, batch: IAdminErrorOccurrenceDraft[]): Promise<boolean> {
		const tenantIds = distinct(batch.map((draft) => draft.occurrence.tenantId));
		if (tenantIds.length === 0) {
			return false;
		}
		if (Number(group.count) === 0) {
			return true;
		}
		for (const tenantId of tenantIds) {
			const seen = await this.occurrences.tenantHasOccurrence(group.id, tenantId);
			if (!seen) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The group's tenants, counted once the batch is stored, when the batch reached a new one; 0 otherwise. Counting
	 * after the insert rather than adding the batch's new tenants keeps a tenant that two processes reach at once from
	 * being counted twice.
	 */
	private async tenantsCountedAfter(groupId: ID, reachesNewTenant: boolean): Promise<number> {
		if (!reachesNewTenant) {
			return 0;
		}
		return this.occurrences.countTenants(groupId);
	}

	/**
	 * Inserts the occurrences: those of HTTP errors in one statement, those with a source id one at a time, so one that
	 * another process inserted since it was read is skipped rather than failing the others.
	 *
	 * @param written Receives each occurrence as it is inserted, so those inserted before a failure are counted.
	 */
	private async insert(
		groupId: ID,
		batch: IAdminErrorOccurrenceDraft[],
		written: IAdminErrorOccurrenceDraft[]
	): Promise<void> {
		const once = batch.filter((draft) => ownIdOf(draft) === null);
		if (once.length > 0) {
			await this.occurrences.createMany(once.map((draft) => ({ ...draft.occurrence, groupId })));
		}
		written.push(...once);
		for (const draft of batch) {
			const id = ownIdOf(draft);
			if (id === null) {
				continue;
			}
			const inserted = await this.occurrences.insertOnce({ ...draft.occurrence, id, groupId });
			if (inserted) {
				written.push(draft);
			}
		}
	}
}
