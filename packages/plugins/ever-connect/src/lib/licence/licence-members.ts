import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EverConnectSql, num, str } from '../ever-connect-sql';

/** The `employee.kind` of an agent; every other row is a person. */
const AGENT_KIND = 'agent';

/**
 * The members of one tenant, for the licence summary only: active people and active agents.
 *
 * The usage report (`EverConnectStore.activeEmployees`), payroll and the statistics count people
 * only and are not changed by this: an agent is a member here because a licence covers "employees
 * and agents". One read, a count for each kind: no id, name or address is read, and nothing is written.
 */
@Injectable()
export class EverConnectLicenceMembers {
	private readonly sql: EverConnectSql;

	constructor(dataSource: DataSource) {
		this.sql = new EverConnectSql(dataSource);
	}

	/**
	 * How many active members the tenant has now, in every organization of it: employee rows that are
	 * active (as `isActive` defaults, unset counts as active), not archived and not deleted. A row whose
	 * `kind` is `agent` is an agent; any other (unset included) is a person.
	 */
	async count(tenantId: string): Promise<{ employees: number; agents: number }> {
		const q = (c: string) => this.sql.q(c);
		const yes = this.sql.dialect === 'postgres' ? 'true' : '1';
		// The tenant id is compared as it is (no cast), so its index serves the count.
		const { rows } = await this.sql.run(
			`SELECT e.${q('kind')} AS ${q('kind')}, COUNT(*) AS ${q('n')} FROM ${q('employee')} e ` +
				`WHERE e.${q('tenantId')} = ${this.sql.ph(1)} ` +
				`AND e.${q('deletedAt')} IS NULL AND (e.${q('isActive')} IS NULL OR e.${q('isActive')} = ${yes}) ` +
				`AND (e.${q('isArchived')} IS NULL OR e.${q('isArchived')} <> ${yes}) ` +
				`GROUP BY e.${q('kind')}`,
			[tenantId]
		);
		let employees = 0;
		let agents = 0;
		for (const row of rows) {
			const n = num(row['n']) ?? 0;
			if (str(row['kind']) === AGENT_KIND) {
				agents += n;
			} else {
				employees += n;
			}
		}
		return { employees, agents };
	}
}
