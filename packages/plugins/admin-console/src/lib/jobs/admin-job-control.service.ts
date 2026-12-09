import { HttpStatus, Injectable } from '@nestjs/common';
import { IsNull } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { ApiErrorCode, ApiException, bumpVersion, CrudService } from '@gauzy/core';
import { oneRowWritten } from '../common/one-row-written';
import { AdminJobControl } from './admin-job-control.entity';
import { IAdminJobControlView } from './admin-jobs.types';
import { scheduleOverrideOf } from './job-schedule';
import { MikroOrmAdminJobControlRepository } from './repository/mikro-orm-admin-job-control.repository';
import { TypeOrmAdminJobControlRepository } from './repository/type-orm-admin-job-control.repository';

/** The version a job reads at before anybody controlled it; the first change states it. */
export const UNCONTROLLED_JOB_VERSION = 0;

/** An operator's change of a job's control. */
export interface IAdminJobControlChange {
	/** Pause or resume; left out, the job stays as it is. */
	paused?: boolean;
	/** A cron expression or `every:<ms>`; `null` or empty clears it; left out, it stays as it is. */
	scheduleOverride?: string | null;
	/** Why, as the operators read it later. */
	reason: string;
	/** The version the change was made against. */
	version: number;
}

/** The columns a change writes. */
interface IControlPatch {
	paused?: boolean;
	scheduleOverride?: string | null;
	reason: string;
	changedById: ID | null;
}

function versionConflict(jobId: string, expectedVersion: number, actualVersion: number): ApiException {
	return new ApiException(
		HttpStatus.CONFLICT,
		ApiErrorCode.ENTITY_VERSION_CONFLICT,
		`The control of job "${jobId}" changed since version ${expectedVersion} was read: it is at version ${actualVersion} now. Read it again and reapply your change.`,
		{ expectedVersion, actualVersion }
	);
}

function nothingToChange(): ApiException {
	return new ApiException(
		HttpStatus.BAD_REQUEST,
		ApiErrorCode.VALIDATION_REQUIRED_FIELD,
		'A control change pauses or resumes the job, or sets or clears its schedule override: state paused or scheduleOverride.'
	);
}

/** The columns a change writes: the members it states, its reason and who made it. */
function patchOf(change: IAdminJobControlChange, changedById: ID | null): IControlPatch {
	const scheduleOverride = scheduleOverrideOf(change.scheduleOverride);
	const changesPause = change.paused !== undefined;
	const changesSchedule = scheduleOverride !== undefined;
	if (!changesPause && !changesSchedule) {
		throw nothingToChange();
	}
	const patch: IControlPatch = { reason: change.reason, changedById };
	if (changesPause) {
		patch.paused = change.paused;
	}
	if (changesSchedule) {
		patch.scheduleOverride = scheduleOverride;
	}
	return patch;
}

/** A job's control as the jobs pages read it, a job nobody controlled included. */
export function toAdminJobControlView(jobId: string, row?: AdminJobControl): IAdminJobControlView {
	if (!row) {
		return {
			jobId,
			paused: false,
			scheduleOverride: null,
			reason: null,
			changedById: null,
			version: UNCONTROLLED_JOB_VERSION
		};
	}
	return {
		jobId: row.jobId,
		paused: row.paused,
		scheduleOverride: row.scheduleOverride ?? null,
		reason: row.reason ?? null,
		changedById: row.changedById ?? null,
		version: row.version,
		updatedAt: row.updatedAt
	};
}

/**
 * The operator's pause and schedule override of each job.
 *
 * Every change states the version it was made against, and a change against an older version is refused with 409
 * naming both: two operators changing one job at once never overwrite each other. The comparison and the write are
 * one statement, so a change that loses the race between them is refused too. A schedule override is checked before
 * anything is read or written.
 *
 * The control rows are the installation's: no tenant, no organization, read only through the operator's routes.
 */
@Injectable()
export class AdminJobControlService extends CrudService<AdminJobControl> {
	constructor(
		readonly typeOrmAdminJobControlRepository: TypeOrmAdminJobControlRepository,
		readonly mikroOrmAdminJobControlRepository: MikroOrmAdminJobControlRepository
	) {
		super(typeOrmAdminJobControlRepository, mikroOrmAdminJobControlRepository);
	}

	/** Every stored control. */
	async listControls(): Promise<IAdminJobControlView[]> {
		const rows = await this.find({ where: { tenantId: IsNull() } });
		return rows.map((row) => toAdminJobControlView(row.jobId, row));
	}

	/** Whether anybody ever controlled the job. */
	async isControlled(jobId: string): Promise<boolean> {
		const row = await this.findRow(jobId);
		return row !== undefined;
	}

	/** A job's control; a job nobody controlled reads as running as declared, at version 0. */
	async findControl(jobId: string): Promise<IAdminJobControlView> {
		const row = await this.findRow(jobId);
		return toAdminJobControlView(jobId, row);
	}

	/**
	 * Pauses or resumes a job, or sets or clears its schedule override.
	 *
	 * @param jobId The job.
	 * @param change What changes, why, and the version it was made against.
	 * @param changedById Who changes it.
	 * @returns The control as stored.
	 * @throws ApiException 400 `ADMIN_SCHEDULE_INVALID` for an override no job can run on, or when the change
	 * changes nothing; 409 `ENTITY_VERSION_CONFLICT` when the control is no longer at the stated version.
	 */
	async change(jobId: string, change: IAdminJobControlChange, changedById: ID | null): Promise<IAdminJobControlView> {
		const patch = patchOf(change, changedById);
		const stored = await this.findRow(jobId);
		if (stored) {
			await this.updateAt(stored, change.version, patch);
		} else {
			await this.createAt(jobId, change.version, patch);
		}
		return this.findControl(jobId);
	}

	private async findRow(jobId: string): Promise<AdminJobControl | undefined> {
		const [row] = await this.find({ where: { jobId, tenantId: IsNull() }, take: 1 });
		return row;
	}

	/** The first control of a job, which only a change made against version 0 writes. */
	private async createAt(jobId: string, version: number, patch: IControlPatch): Promise<void> {
		if (version !== UNCONTROLLED_JOB_VERSION) {
			throw versionConflict(jobId, version, UNCONTROLLED_JOB_VERSION);
		}
		try {
			await this.create({
				jobId,
				paused: false,
				scheduleOverride: null,
				...patch,
				version: bumpVersion(UNCONTROLLED_JOB_VERSION),
				tenantId: null,
				organizationId: null
			});
		} catch (error) {
			const createdMeanwhile = await this.findRow(jobId);
			if (!createdMeanwhile) {
				throw error;
			}
			throw versionConflict(jobId, version, createdMeanwhile.version);
		}
	}

	/** A change of a stored control, written only while the control is still at the stated version. */
	private async updateAt(stored: AdminJobControl, version: number, patch: IControlPatch): Promise<void> {
		if (stored.version !== version) {
			throw versionConflict(stored.jobId, version, stored.version);
		}
		const result = await this.update({ id: stored.id, version }, { ...patch, version: bumpVersion(version) });
		if (oneRowWritten(result)) {
			return;
		}
		const current = await this.findRow(stored.jobId);
		throw versionConflict(stored.jobId, version, current?.version ?? UNCONTROLLED_JOB_VERSION);
	}
}
