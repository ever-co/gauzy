import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';

/** Who is at the returns desk: their permissions, and the organization they look at. */
@Injectable({ providedIn: 'root' })
export class ReturnsAccessService {
	private readonly store = inject(Store);
	private readonly permissions = toSignal(this.store.userRolePermissions$, { initialValue: [] });
	private readonly organization = toSignal(this.store.selectedOrganization$, { initialValue: null });

	/** The organization whose returns are shown; every page reads again when another one is selected. */
	readonly organizationId = computed<ID | null>(() => this.organization()?.id ?? null);

	readonly holds = (permission: PermissionsEnum): boolean =>
		(this.permissions() ?? []).some((row) => row.permission === permission && row.enabled);

	/** The owner of the records asked for, as the list routes of the API require it. */
	scope(): { organizationId: ID; tenantId?: ID } {
		const { id: organizationId, tenantId } = this.organization() ?? {};
		return { organizationId: organizationId as ID, ...(tenantId ? { tenantId } : {}) };
	}
}
