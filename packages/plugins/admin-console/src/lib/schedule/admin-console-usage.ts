import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ADMIN_CONSOLE_FEATURE_ROW } from '../admin-console.features';
import { messageOf } from './repeating-pass';

/**
 * Whether any tenant uses the console: whether a live tenant holds a live, enabled toggle of a live
 * `FEATURE_ADMIN_CONSOLE` row, at tenant scope or for a live organization.
 *
 * It is the toggle the feature guard reads: a toggle row decides for its scope, and a scope with no row reads the
 * configured default, which is off for this code. So with no enabled toggle, no tenant reaches the console, and the
 * worker's half reads and writes nothing of its own.
 *
 * The answer is read by one query, at boot and once a minute, through the TypeORM connection both ORM modes keep.
 * A read that fails keeps the answer of the last read that succeeded (off before the first), logged once until a read
 * succeeds: a database that blinks must not read as "no tenant uses the console", which lifts every operator's pause.
 */
@Injectable()
export class AdminConsoleUsage {
	private readonly logger = new Logger(AdminConsoleUsage.name);
	private on = false;
	private failing = false;

	constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

	/** Whether a tenant used the console at the last read. */
	isOn(): boolean {
		return this.on;
	}

	/** Whether the last read failed, so the answer is that of an earlier read, or off before any succeeded. */
	lastReadFailed(): boolean {
		return this.failing;
	}

	/** Reads whether a tenant uses the console. Never rejects: a failed read answers as the last one that succeeded. */
	async refresh(): Promise<boolean> {
		try {
			this.on = await this.anyEnabledToggle();
			this.failing = false;
		} catch (error) {
			this.noteFailure(error);
		}
		return this.on;
	}

	private noteFailure(error: unknown): void {
		if (this.failing) {
			return;
		}
		this.failing = true;
		const answer = this.on ? 'on' : 'off';
		this.logger.warn(
			`Could not read whether a tenant uses the console, so it stays ${answer}: ${messageOf(error)}`
		);
	}

	private async anyEnabledToggle(): Promise<boolean> {
		const rows: unknown[] = await this.dataSource.query(this.enabledToggleQuery(), [
			ADMIN_CONSOLE_FEATURE_ROW.code
		]);
		return rows.length > 0;
	}

	/**
	 * One live enabled toggle of the code's live catalogue row, of a live tenant, at most: a tenant-wide toggle, or one
	 * of a live organization. `TRUE` is a boolean on every dialect.
	 */
	private enabledToggleQuery(): string {
		const q = (name: string) => this.dataSource.driver.escape(name);
		const code = this.dataSource.driver.createParameter('code', 0);
		const toggle = q('toggle');
		const feature = q('feature');
		const tenant = q('tenant');
		const organization = q('organization');
		return [
			`SELECT ${toggle}.${q('id')} FROM ${q('feature_organization')} ${toggle}`,
			`INNER JOIN ${feature} ${feature} ON ${feature}.${q('id')} = ${toggle}.${q('featureId')}`,
			`INNER JOIN ${tenant} ${tenant} ON ${tenant}.${q('id')} = ${toggle}.${q('tenantId')}`,
			// An organization of another tenant is no organization of the toggle's: the toggle then counts for none.
			`LEFT JOIN ${organization} ${organization} ON ${organization}.${q('id')} = ${toggle}.${q('organizationId')}`,
			`AND ${organization}.${q('tenantId')} = ${toggle}.${q('tenantId')}`,
			`WHERE ${feature}.${q('code')} = ${code}`,
			`AND ${toggle}.${q('isEnabled')} = TRUE`,
			`AND ${toggle}.${q('deletedAt')} IS NULL`,
			`AND ${feature}.${q('deletedAt')} IS NULL`,
			`AND ${tenant}.${q('deletedAt')} IS NULL`,
			`AND (${toggle}.${q('organizationId')} IS NULL OR (${organization}.${q('id')} IS NOT NULL AND ${organization}.${q('deletedAt')} IS NULL))`,
			'LIMIT 1'
		].join(' ');
	}
}
