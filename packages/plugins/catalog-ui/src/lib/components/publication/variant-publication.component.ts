import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { forkJoin, Observable, of, switchMap } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { catalogChange, catalogRead } from '../../common/catalog-request';
import { ICatalogChannel, IChannelPublication } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { ChannelTableComponent } from './channel-table.component';
import { ownPublications, publicationsAfter } from './publication-set';

/**
 * Where a variant is sold: wherever its item is, until it gets channels of its own. Those only narrow the ones of
 * the item: the variant is not sold where the item is not published. The panel says which of the two holds, and
 * changes from one to the other.
 */
@Component({
	selector: 'ngx-variant-publication',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		ChannelTableComponent,
		NbButtonModule,
		TranslatePipe
	],
	templateUrl: './variant-publication.component.html',
	styleUrl: './variant-publication.component.scss'
})
export class VariantPublicationComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);

	readonly variantId = input.required<ID>();
	/** Its item: the variant starts from the channels of it when it gets channels of its own. */
	readonly productId = input.required<ID>();

	protected readonly mayEdit = inject(CatalogContextService).may(PermissionsEnum.PRODUCTS_EDIT);
	protected readonly channels = catalogRead<ICatalogChannel[]>();
	protected readonly rows = catalogRead<IChannelPublication[]>();
	protected readonly change = catalogChange();

	protected readonly followsItem = computed(() => this.rows.answer()?.length === 0);

	constructor() {
		effect(() => {
			this.variantId();
			untracked(() => {
				this.rows.clear();
				this.change.startOver();
				this.load();
			});
		});
	}

	protected load(): void {
		this.channels.start(this.lists.channels());
		this.rows.start(this.api.variantChannels(this.variantId()));
	}

	protected leaveItem(channels: readonly ICatalogChannel[]): void {
		// Both are read right before. The item may have been published or taken off somewhere else, and a variant that
		// got channels of its own meanwhile keeps them.
		this.write((id) =>
			forkJoin([this.api.variantChannels(id), this.api.productChannels(this.productId())]).pipe(
				switchMap(([own, item]) =>
					own.length ? of(own) : this.api.replaceVariantChannels(id, ownPublications(channels, item))
				)
			)
		);
	}

	protected followItem(): void {
		this.write((id) => this.api.replaceVariantChannels(id, []));
	}

	protected setPublished(channelIds: ID[], isPublished: boolean): void {
		// The set is read again first: it is written whole, and somebody else may have changed another channel. One
		// without rows follows its item again meanwhile. A row for this channel alone would take it off all the others,
		// so nothing is written and the panel shows that it follows.
		this.write((id) =>
			this.api
				.variantChannels(id)
				.pipe(
					switchMap((rows) =>
						rows.length
							? this.api.replaceVariantChannels(id, publicationsAfter(rows, channelIds, isPublished))
							: of(rows)
					)
				)
		);
	}

	private write(request: (variantId: ID) => Observable<IChannelPublication[]>): void {
		const variantId = this.variantId();
		this.change.run(request(variantId), (rows) => {
			if (this.variantId() === variantId) this.rows.put(rows);
		});
	}
}
