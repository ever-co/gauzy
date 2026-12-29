import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ChannelStatus, ID } from '@gauzy/contracts';
import { ICatalogChannel, IChannelPublication, PublicationStatus } from '../../models/catalog.model';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogStatusComponent } from '../shared/catalog-status.component';

interface IChannelRow {
	channel: ICatalogChannel;
	status: PublicationStatus;
	labelKey: string;
	/** When the present state began, where the API keeps it. */
	since: string | null;
	isPublished: boolean;
	/** The channel itself is not open, so what is published on it is not sold yet, or not any more. */
	isChannelClosed: boolean;
}

/**
 * Where something is sold: every channel of the organization, whether it is published there and since when, with one
 * button per channel that publishes it or takes it off. The page around it makes the change.
 */
@Component({
	selector: 'ngx-channel-table',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogInactiveDirective, CatalogStatusComponent, NbButtonModule, TranslatePipe],
	templateUrl: './channel-table.component.html',
	styleUrl: './channel-table.component.scss'
})
export class ChannelTableComponent {
	private readonly translate = inject(TranslateService);

	readonly channels = input.required<readonly ICatalogChannel[]>();
	readonly publications = input.required<readonly IChannelPublication[]>();
	readonly mayEdit = input(false);
	readonly saving = input(false);
	/** Names the table for a screen reader. */
	readonly labelKey = input.required<string>();

	readonly publish = output<ID[]>();
	readonly unpublish = output<ID[]>();

	protected readonly rows = computed(() => this.channels().map((channel) => this.rowOf(channel)));
	private readonly unpublished = computed(() => this.rows().filter((row) => !row.isPublished));
	/** Worth a button of its own only where it saves a click. */
	protected readonly offersAll = computed(() => this.mayEdit() && this.unpublished().length > 1);

	protected toggle({ channel, isPublished }: IChannelRow): void {
		if (this.saving()) return;
		(isPublished ? this.unpublish : this.publish).emit([channel.id]);
	}

	protected publishAll(): void {
		if (!this.saving()) this.publish.emit(this.unpublished().map(({ channel }) => channel.id));
	}

	private rowOf(channel: ICatalogChannel): IChannelRow {
		const row = this.publications().find(({ channelId }) => channelId === channel.id);
		const status = row?.status ?? PublicationStatus.DRAFT;
		const isPublished = status === PublicationStatus.ACTIVE;
		const isWithdrawn = status === PublicationStatus.ARCHIVED;
		return {
			channel,
			status,
			labelKey: isPublished
				? 'CATALOG.CHANNELS.PUBLISHED'
				: isWithdrawn
					? 'CATALOG.CHANNELS.WITHDRAWN'
					: 'CATALOG.CHANNELS.NOT_PUBLISHED',
			since: this.day(isPublished ? row?.publishedAt : isWithdrawn ? row?.unpublishedAt : null),
			isPublished,
			isChannelClosed: channel.status !== ChannelStatus.ACTIVE
		};
	}

	private day(moment: string | Date | null | undefined): string | null {
		if (!moment) return null;
		const language = this.translate.getCurrentLang() || undefined;
		return new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(moment));
	}
}
