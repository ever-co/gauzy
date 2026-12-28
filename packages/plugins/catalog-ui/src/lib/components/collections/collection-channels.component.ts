import { ChangeDetectionStrategy, Component, effect, inject, input, untracked } from '@angular/core';
import { switchMap } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
import { ICatalogChannel, IChannelPublication } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { ChannelTableComponent } from '../publication/channel-table.component';
import { publicationsAfter } from '../publication/publication-set';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';

/** The channels a collection is shown on. */
@Component({
	selector: 'ngx-collection-channels',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogNoticeComponent, CatalogRefusedComponent, ChannelTableComponent],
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
export class CollectionChannelsComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);

	readonly collectionId = input.required<ID>();
	readonly mayEdit = input(false);

	protected readonly channels = catalogRead<ICatalogChannel[]>();
	protected readonly rows = catalogRead<IChannelPublication[]>();
	protected readonly change = new CatalogChange();

	constructor() {
		effect(() => {
			this.collectionId();
			untracked(() => {
				this.rows.clear();
				this.change.forget();
				this.load();
			});
		});
	}

	protected load(): void {
		this.channels.start(this.lists.channels());
		this.rows.start(this.api.collectionChannels(this.collectionId()));
	}

	/** The set is read again before it is written whole, so a channel somebody else changed meanwhile stays so. */
	protected setPublished(channelIds: ID[], isPublished: boolean): void {
		const collectionId = this.collectionId();
		const request = this.api
			.collectionChannels(collectionId)
			.pipe(
				switchMap((rows) =>
					this.api.replaceCollectionChannels(collectionId, publicationsAfter(rows, channelIds, isPublished))
				)
			);
		this.change.run(request, (rows) => {
			if (this.collectionId() === collectionId) this.rows.answer.set(rows);
		});
	}
}
