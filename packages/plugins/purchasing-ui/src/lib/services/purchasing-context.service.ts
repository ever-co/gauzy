import { inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Observable } from 'rxjs';
import { distinctUntilChanged, filter, map, shareReplay } from 'rxjs/operators';
import { ID, IOrganization, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';

/** The organization the pages work in, and its tenant. */
export interface PurchasingScope {
	organizationId: ID;
	tenantId?: ID;
	/** The currency the organization keeps its books in. */
	currency?: string;
}

/** Who is looking, and at which organization. */
@Injectable({ providedIn: 'root' })
export class PurchasingContextService {
	private readonly store = inject(Store);
	private readonly permissions = toSignal(this.store.userRolePermissions$);

	/** The organization selected in the header, again whenever another one is selected. */
	readonly scope$: Observable<PurchasingScope> = this.store.selectedOrganization$.pipe(
		filter((organization: IOrganization | null): organization is IOrganization => !!organization?.id),
		map((organization) => ({
			organizationId: organization.id,
			tenantId: organization.tenantId ?? this.store.user?.tenantId,
			currency: organization.currency
		})),
		distinctUntilChanged((before, after) => before.organizationId === after.organizationId),
		shareReplay({ bufferSize: 1, refCount: true })
	);

	/** Whether the user holds a permission. Read in a template or a `computed`, it follows a change of the role. */
	readonly can = (permission: PermissionsEnum): boolean => {
		this.permissions();
		return this.store.hasPermission(permission);
	};
}
