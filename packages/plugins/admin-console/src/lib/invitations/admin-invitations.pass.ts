import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { FeatureService, InviteLifecycleService, runInMikroOrmContext } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsoleUsage } from '../schedule/admin-console-usage';
import { RepeatingPass } from '../schedule/repeating-pass';
import { isAdminInviteFollowUpEnabled } from './admin-invitations-switch';

/** How often pending invitations are reminded and lapsed ones marked expired. */
export const ADMIN_INVITATIONS_PASS_MS = 60 * 60_000;

/** How long after boot the first pass runs, so that a restart does not wait an hour. */
export const ADMIN_INVITATIONS_FIRST_PASS_MS = 60_000;

/**
 * The follow-up of pending invitations, in the API, which sends the platform's emails: once an hour, each pending
 * invitation of an organization with the console on gets its reminder at the half of its life, once, and is marked
 * expired once it lapses. Invitations are never deleted.
 *
 * Unless the deployment sets `GAUZY_ADMIN_INVITE_FOLLOW_UP_ENABLED=true`, read once at boot, it never runs in this
 * process: no reminder, nothing marked expired, whatever the tenants' toggles say. The reminder links to this
 * process's own `clientBaseUrl`, which where products share the database may be another product than the invitation's.
 *
 * Nothing is read beyond one query while no tenant uses the console, and an organization whose toggle turns the
 * console off is left alone. Several API processes may run the pass together: the reminder is claimed on its row,
 * and marking an invitation expired twice changes nothing.
 *
 * The pass runs outside any request, so under DB_ORM=mikro-orm it runs in a MikroORM request context of its own.
 */
@Injectable()
export class AdminInvitationsPass implements OnApplicationBootstrap, OnModuleDestroy {
	private readonly logger = new Logger(AdminInvitationsPass.name);
	private readonly enabled = isAdminInviteFollowUpEnabled(process.env, (message) => this.logger.warn(message));
	private readonly pass: RepeatingPass;
	private firstPass?: ReturnType<typeof setTimeout>;

	constructor(
		private readonly usage: AdminConsoleUsage,
		private readonly features: FeatureService,
		private readonly invitations: InviteLifecycleService,
		/** Opens the MikroORM request context the pass runs in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {
		this.pass = new RepeatingPass('invitation follow-up', ADMIN_INVITATIONS_PASS_MS, () =>
			runInMikroOrmContext(this.orm, () => this.followUp(new Date()))
		);
	}

	/** Starts the hourly pass, and runs a first one a minute after boot, where the deployment switched it on. */
	onApplicationBootstrap(): void {
		if (!this.enabled) {
			return;
		}
		this.pass.start();
		this.firstPass = setTimeout(() => void this.pass.runOnce(), ADMIN_INVITATIONS_FIRST_PASS_MS);
		this.firstPass.unref?.();
	}

	/** Starts no further pass and waits for the one in progress. */
	async onModuleDestroy(): Promise<void> {
		clearTimeout(this.firstPass);
		await this.pass.stop();
	}

	/**
	 * One pass: for each organization of a tenant using the console that holds pending invitations, and has the
	 * console on, marks the lapsed ones expired, then reminds those past the half of their life.
	 *
	 * @param now - The time of the pass.
	 */
	async followUp(now: Date): Promise<void> {
		if (!this.enabled) {
			return;
		}
		const tenantIds = await this.usage.tenantIdsUsingConsole();
		if (tenantIds.length === 0) {
			return;
		}

		const scopes = await this.invitations.scopesWithPendingInvitations(tenantIds);
		for (const scope of scopes) {
			const usesConsole = await this.features.isFeatureEnabledIn(AdminConsoleFeatures.ADMIN_CONSOLE, scope);
			if (!usesConsole) {
				continue;
			}
			await this.invitations.expireLapsed(scope, now);
			await this.invitations.remindAtHalfLife(scope, now);
		}
	}
}
