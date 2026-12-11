import { Injectable } from '@nestjs/common';
import { AdminErrorStatus } from '@gauzy/contracts';
import { CrudService } from '@gauzy/core';
import { oneRowWritten } from '../common/one-row-written';
import { AdminErrorGroup } from './admin-error-group.entity';
import { IAdminErrorGroupDraft } from './admin-errors.types';
import { MikroOrmAdminErrorGroupRepository } from './repository/mikro-orm-admin-error-group.repository';
import { TypeOrmAdminErrorGroupRepository } from './repository/type-orm-admin-error-group.repository';

/** How many times the counts are written again when another process changed them in between. */
const COUNT_WRITE_ATTEMPTS = 5;

/** How many releases a group lists, the latest ones. */
const RELEASES_KEPT = 50;

/** What a batch of occurrences adds to its group. */
export interface IAdminErrorGroupIncrement {
	readonly count: number;
	readonly firstSeenAt: Date;
	readonly lastSeenAt: Date;
	/**
	 * The tenants the group's occurrences reach, counted once the batch was stored, or 0 when the batch reached no
	 * tenant for the first time. The group keeps the higher of this and its own figure: of two processes that reach new
	 * tenants at once, the one that counts last sees both.
	 */
	readonly tenantsCounted: number;
	readonly releases: readonly string[];
}

function earlierOf(left: Date, right: Date): Date {
	if (right.getTime() < left.getTime()) {
		return right;
	}
	return left;
}

function laterOf(left: Date, right: Date): Date {
	if (right.getTime() > left.getTime()) {
		return right;
	}
	return left;
}

/** The group's releases with the batch's added, each once, the latest {@link RELEASES_KEPT}. */
function releasesAfter(stored: string[] | null | undefined, added: readonly string[]): string[] {
	const releases = [...(stored ?? [])];
	for (const release of added) {
		if (!releases.includes(release)) {
			releases.push(release);
		}
	}
	return releases.slice(-RELEASES_KEPT);
}

function countsAfter(group: AdminErrorGroup, added: IAdminErrorGroupIncrement) {
	return {
		count: Number(group.count) + added.count,
		firstSeenAt: earlierOf(new Date(group.firstSeenAt), added.firstSeenAt),
		lastSeenAt: laterOf(new Date(group.lastSeenAt), added.lastSeenAt),
		tenantsAffected: Math.max(Number(group.tenantsAffected), added.tenantsCounted),
		releases: releasesAfter(group.releases, added.releases)
	};
}

/**
 * The error groups, one per fingerprint. Groups are the installation's: no tenant, no organization; the tenants an
 * error reached are those of its occurrences.
 *
 * Several processes write the same group: each one's counts are compared and set on the count it read, so no batch
 * is lost or counted twice.
 */
@Injectable()
export class AdminErrorGroupService extends CrudService<AdminErrorGroup> {
	constructor(
		readonly typeOrmAdminErrorGroupRepository: TypeOrmAdminErrorGroupRepository,
		readonly mikroOrmAdminErrorGroupRepository: MikroOrmAdminErrorGroupRepository
	) {
		super(typeOrmAdminErrorGroupRepository, mikroOrmAdminErrorGroupRepository);
	}

	/** The group of a fingerprint, or none. */
	async findByFingerprint(fingerprint: string): Promise<AdminErrorGroup | null> {
		const [group] = await this.find({ where: { fingerprint }, take: 1 });
		return group ?? null;
	}

	/**
	 * The group of the draft's fingerprint, created `NEW` with no occurrence counted when none is stored. Of two
	 * processes that create it at once, one creates it and the other reads it.
	 *
	 * @param draft The group as its first occurrence describes it.
	 * @param seenAt When its first occurrence of the batch happened.
	 */
	async findOrCreate(draft: IAdminErrorGroupDraft, seenAt: Date): Promise<AdminErrorGroup> {
		const stored = await this.findByFingerprint(draft.fingerprint);
		if (stored) {
			return stored;
		}
		try {
			return await this.create({
				...draft,
				status: AdminErrorStatus.NEW,
				firstSeenAt: seenAt,
				lastSeenAt: seenAt,
				count: 0,
				tenantsAffected: 0,
				releases: [],
				tenantId: null,
				organizationId: null
			});
		} catch (error) {
			const created = await this.findByFingerprint(draft.fingerprint);
			if (created) {
				return created;
			}
			throw error;
		}
	}

	/**
	 * Adds a batch of occurrences to the group's count, first and last seen, tenants and releases. The status is left
	 * as it is.
	 *
	 * @param group The group as it was read.
	 * @param added What the batch adds.
	 * @throws Error when other processes changed the counts on every attempt.
	 */
	async addOccurrences(group: AdminErrorGroup, added: IAdminErrorGroupIncrement): Promise<void> {
		let current = group;
		for (let attempt = 0; attempt < COUNT_WRITE_ATTEMPTS; attempt++) {
			const written = await this.update({ id: current.id, count: current.count }, countsAfter(current, added));
			if (oneRowWritten(written)) {
				return;
			}
			current = (await this.findByFingerprint(group.fingerprint)) ?? current;
		}
		throw new Error(`the counts of error group ${group.id} changed under each of ${COUNT_WRITE_ATTEMPTS} writes`);
	}
}
