import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, map } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { SUBSCRIPTION_BILLING_FEATURE } from '../subscription-ui.constants';

/** Who is at the subscriptions desk: their permissions, and the organization they look at. */
@Injectable({ providedIn: 'root' })
export class SubscriptionAccessService {
	private readonly store = inject(Store);
	private readonly permissions = toSignal(this.store.userRolePermissions$, { initialValue: [] });
	private readonly organization = toSignal(this.store.selectedOrganization$, { initialValue: null });

	/** The organization whose subscriptions are shown; every page reads again when another one is selected. */
	readonly organizationId = computed<ID | null>(() => this.organization()?.id ?? null);

	/** The currency a new plan starts with. */
	readonly currency = computed<string | null>(() => this.organization()?.currency ?? null);

	/** Whether recurring billing is on for the organization; its switches arrive a moment after the organization. */
	readonly billingOn = toSignal(
		combineLatest([
			this.store.selectedOrganization$,
			this.store.featureOrganizations$,
			this.store.featureTenant$
		]).pipe(map(() => this.store.hasFeatureEnabled(SUBSCRIPTION_BILLING_FEATURE))),
		{ initialValue: false }
	);

	/** Whether the person may start billing runs, and mark a billing period paid, waived or refunded. */
	readonly mayBill = computed(() => this.billingOn() && this.holds(PermissionsEnum.SUBSCRIPTIONS_BILL));

	readonly holds = (permission: PermissionsEnum): boolean =>
		(this.permissions() ?? []).some((row) => row.permission === permission && row.enabled);

	/** The owner of the records asked for, as the list routes of the API require it. */
	scope(): { organizationId: ID; tenantId?: ID } {
		const { id: organizationId, tenantId } = this.organization() ?? {};
		return { organizationId: organizationId as ID, ...(tenantId ? { tenantId } : {}) };
	}
}
