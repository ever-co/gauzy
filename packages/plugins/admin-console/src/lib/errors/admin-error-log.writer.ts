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

/** What a batch of occurrences adds to its group. */
function incrementOf(written: readonly IAdminErrorOccurrenceDraft[], newTenants: number): IAdminErrorGroupIncrement {
	const times = written.map(timeOf);
	return {
		count: written.length,
		firstSeenAt: new Date(Math.min(...times)),
		lastSeenAt: new Date(Math.max(...times)),
		newTenants,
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
 * first and last seen, new tenants and releases are added to the group. An occurrence of a failed run or a dead letter
 * carries the id its source gives it, so one another process or an earlier pass stored is skipped and counted once.
 *
 * A group that cannot be written does not hold the others: its occurrences are left out, and the error names it once
 * every other group is written.
 */
@Injectable()
export class AdminErrorLogWriter {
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
		const newTenants = await this.countNewTenants(group, fresh);
		const written = await this.insert(group.id, fresh);
		if (written.length === 0) {
			return;
		}
		await this.groups.addOccurrences(group, incrementOf(written, newTenants));
	}

	/** The drafts whose source id no stored occurrence has. */
	private async withoutStored(batch: IAdminErrorOccurrenceDraft[]): Promise<IAdminErrorOccurrenceDraft[]> {
		const stored = await this.occurrences.storedIds(distinct(batch.map(ownIdOf)));
		return batch.filter((draft) => {
			const id = ownIdOf(draft);
			return id === null || !stored.has(id);
		});
	}

	/** How many tenants of the batch the group reaches for the first time. */
	private async countNewTenants(group: AdminErrorGroup, batch: IAdminErrorOccurrenceDraft[]): Promise<number> {
		const tenantIds = distinct(batch.map((draft) => draft.occurrence.tenantId));
		if (Number(group.count) === 0) {
			return tenantIds.length;
		}
		let newTenants = 0;
		for (const tenantId of tenantIds) {
			const seen = await this.occurrences.tenantHasOccurrence(group.id, tenantId);
			if (!seen) {
				newTenants += 1;
			}
		}
		return newTenants;
	}

	/**
	 * Inserts the occurrences: those of HTTP errors in one statement, those with a source id one at a time, so one that
	 * another process inserted since it was read is skipped rather than failing the others.
	 *
	 * @returns The occurrences this call inserted.
	 */
	private async insert(groupId: ID, batch: IAdminErrorOccurrenceDraft[]): Promise<IAdminErrorOccurrenceDraft[]> {
		const once = batch.filter((draft) => ownIdOf(draft) === null);
		if (once.length > 0) {
			await this.occurrences.createMany(once.map((draft) => ({ ...draft.occurrence, groupId })));
		}
		const written = [...once];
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
		return written;
	}
}
