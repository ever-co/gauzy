import { computed, inject, Injectable, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { ICatalogScope } from '../models/catalog.model';

/** Whose catalog is shown and what the signed-in person may do in it, as signals the pages follow. */
@Injectable({ providedIn: 'root' })
export class CatalogContextService {
	private readonly store = inject(Store);
	private readonly user = toSignal(this.store.user$);
	private readonly permissions = toSignal(this.store.userRolePermissions$);

	/** The organization chosen in the header; empty while none, or all of them, are chosen. */
	readonly organizationId: Signal<ID | null> = toSignal(
		this.store.selectedOrganization$.pipe(map((organization) => organization?.id ?? null)),
		{ initialValue: null }
	);

	/**
	 * Who a write is for; empty while no single organization is chosen. It stays the same one while the profile of the
	 * person changes, because the pages start over, with what was typed in them, when it is another.
	 */
	readonly scope: Signal<ICatalogScope | null> = computed(
		() => {
			const organizationId = this.organizationId();
			const tenantId = this.user()?.tenantId;
			return organizationId ? { organizationId, ...(tenantId ? { tenantId } : {}) } : null;
		},
		{ equal: (a, b) => a?.organizationId === b?.organizationId && a?.tenantId === b?.tenantId }
	);

	/** Whether the person holds one of the permissions, now and after they change. */
	may(...permissions: PermissionsEnum[]): Signal<boolean> {
		return computed(() => {
			this.permissions();
			return this.store.hasAnyPermission(...permissions);
		});
	}
}
