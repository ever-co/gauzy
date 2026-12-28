import { ChangeDetectionStrategy, Component, effect, inject, input, output, untracked } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
import { ICatalogChannel, IChannelPublication } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { ChannelTableComponent } from './channel-table.component';

/** The channels an item is published on. Its variants are sold there too, unless they have channels of their own. */
@Component({
	selector: 'ngx-product-publication',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogNoticeComponent, CatalogRefusedComponent, ChannelTableComponent, TranslatePipe],
	template: `
		<ngx-catalog-notice
			permissionKey="CATALOG.NOTICE.CHANNELS_PERMISSION"
			[refusal]="channels.refusal() ?? rows.refusal()"
			[loading]="!channels.answer() || !rows.answer()"
			(retry)="load()"
		></ngx-catalog-notice>
		@if (channels.answer(); as list) {
			@if (rows.answer(); as published) {
				<ngx-channel-table
					labelKey="CATALOG.CHANNELS.TITLE"
					[channels]="list"
					[publications]="published"
					[mayEdit]="mayEdit()"
					[saving]="change.saving()"
					(publish)="setPublished($event, true)"
					(unpublish)="setPublished($event, false)"
				></ngx-channel-table>
			}
		}
		<ngx-catalog-refused [change]="change"></ngx-catalog-refused>
	`
})
export class ProductPublicationComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);

	readonly productId = input.required<ID>();
	/** The rows after they were read or changed: a variant that follows its item is sold where they say. */
	readonly changed = output<IChannelPublication[]>();

	protected readonly mayEdit = inject(CatalogContextService).may(PermissionsEnum.PRODUCTS_EDIT);
	protected readonly channels = catalogRead<ICatalogChannel[]>();
	protected readonly rows = catalogRead<IChannelPublication[]>();
	protected readonly change = new CatalogChange();

	constructor() {
		effect(() => {
			this.productId();
			untracked(() => {
				this.rows.clear();
				this.change.forget();
				this.load();
			});
		});
		effect(() => {
			const rows = this.rows.answer();
			if (rows) this.changed.emit(rows);
		});
	}

	protected load(): void {
		this.channels.start(this.lists.channels());
		this.rows.start(this.api.productChannels(this.productId()));
	}

	protected setPublished(channelIds: ID[], isPublished: boolean): void {
		const productId = this.productId();
		const request = isPublished
			? this.api.publishProduct(productId, channelIds)
			: this.api.unpublishProduct(productId, channelIds);
		this.change.run(request, (rows) => {
			if (this.productId() === productId) this.rows.answer.set(rows);
		});
	}
}
