import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable, switchMap } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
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
 * Where a variant is sold: wherever its item is, until it gets channels of its own. The panel says which of the two
 * holds, and changes from one to the other.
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
	/** The rows of its item: what the variant starts from when it gets channels of its own. */
	readonly itemPublications = input.required<readonly IChannelPublication[]>();

	protected readonly mayEdit = inject(CatalogContextService).may(PermissionsEnum.PRODUCTS_EDIT);
	protected readonly channels = catalogRead<ICatalogChannel[]>();
	protected readonly rows = catalogRead<IChannelPublication[]>();
	protected readonly change = new CatalogChange();

	protected readonly followsItem = computed(() => this.rows.answer()?.length === 0);

	constructor() {
		effect(() => {
			this.variantId();
			untracked(() => {
				this.rows.clear();
				this.change.forget();
				this.load();
			});
		});
	}

	protected load(): void {
		this.channels.start(this.lists.channels());
		this.rows.start(this.api.variantChannels(this.variantId()));
	}

	protected leaveItem(channels: readonly ICatalogChannel[]): void {
		this.write((id) => this.api.replaceVariantChannels(id, ownPublications(channels, this.itemPublications())));
	}

	protected followItem(): void {
		this.write((id) => this.api.replaceVariantChannels(id, []));
	}

	protected setPublished(channelIds: ID[], isPublished: boolean): void {
		// The set is read again first: it is written whole, and somebody else may have changed another channel.
		this.write((id) =>
			this.api
				.variantChannels(id)
				.pipe(
					switchMap((rows) =>
						this.api.replaceVariantChannels(id, publicationsAfter(rows, channelIds, isPublished))
					)
				)
		);
	}

	private write(request: (variantId: ID) => Observable<IChannelPublication[]>): void {
		const variantId = this.variantId();
		this.change.run(request(variantId), (rows) => {
			if (this.variantId() === variantId) this.rows.answer.set(rows);
		});
	}
}
