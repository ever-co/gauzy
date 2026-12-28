import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { catchError, defer, forkJoin, map, Observable, of, switchMap, throwError } from 'rxjs';
import { ID, IImageAsset, PermissionsEnum } from '@gauzy/contracts';
import { ImageAssetService } from '@gauzy/ui-core/core';
import { VARIANT_IMAGE_FOLDER } from '../../catalog-ui.constants';
import { catalogChange, catalogRead } from '../../common/catalog-request';
import { IVariantMedia } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { moved } from '../shared/order';
import { OrderButtonsComponent } from '../shared/order-buttons.component';

let panels = 0;

/** One image of the variant with where to load it from; nowhere when the person may not see the image library. */
interface IMediaImage {
	media: IVariantMedia;
	url: string | null;
	name: string;
}

function inOrder(rows: readonly IVariantMedia[]): IVariantMedia[] {
	return [...rows].sort((a, b) => a.position - b.position);
}

/**
 * The images of a variant in their order, one of them the main one. An image is added by uploading it into the image
 * library, and taking it out of the variant leaves it there.
 */
@Component({
	selector: 'ngx-variant-media',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		NbButtonModule,
		OrderButtonsComponent,
		TranslatePipe
	],
	providers: [ImageAssetService],
	templateUrl: './variant-media.component.html',
	styleUrl: './variant-media.component.scss'
})
export class VariantMediaComponent {
	private readonly api = inject(CatalogApiService);
	private readonly assets = inject(ImageAssetService);
	private readonly context = inject(CatalogContextService);

	readonly variantId = input.required<ID>();

	protected readonly id = `variant-media-${++panels}`;
	protected readonly mayEdit = this.context.may(PermissionsEnum.PRODUCTS_EDIT);
	private readonly mayUpload = this.context.may(PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.MEDIA_GALLERY_ADD);
	protected readonly offersUpload = computed(() => this.mayEdit() && this.mayUpload());

	protected readonly read = catalogRead<IVariantMedia[]>();
	protected readonly change = catalogChange();
	/** The files of the last upload that did not arrive while others did. */
	protected readonly notUploaded = signal<readonly string[]>([]);
	/** The images by their id, as far as they were read. */
	private readonly loaded = signal<ReadonlyMap<ID, IImageAsset>>(new Map());

	protected readonly images = computed<IMediaImage[]>(() =>
		inOrder(this.read.answer() ?? []).map((media) => {
			const asset = this.loaded().get(media.imageAssetId);
			return { media, url: asset?.thumbUrl || asset?.fullUrl || null, name: asset?.name ?? '' };
		})
	);

	constructor() {
		effect(() => {
			this.variantId();
			untracked(() => {
				this.read.clear();
				this.notUploaded.set([]);
				this.change.startOver();
				this.load();
			});
		});
		effect(() => {
			const rows = this.read.answer() ?? [];
			untracked(() => this.loadImages(rows.map(({ imageAssetId }) => imageAssetId)));
		});
	}

	protected load(): void {
		this.read.start(this.api.variantMedia(this.variantId()));
	}

	protected upload(field: HTMLInputElement): void {
		const files = [...(field.files ?? [])];
		// The same file can be chosen again after a refusal.
		field.value = '';
		const scope = this.context.scope();
		if (!files.length || !scope) return;
		const uploads = files.map((file) =>
			defer(() => this.assets.upload(file, VARIANT_IMAGE_FOLDER, scope)).pipe(
				map((asset) => ({ file, asset, error: null as unknown })),
				catchError((error: unknown) => of({ file, asset: null, error }))
			)
		);
		this.write((variantId) =>
			forkJoin(uploads).pipe(
				switchMap((results) => {
					const assets = results.flatMap(({ asset }) => asset ?? []);
					const failed = results.filter(({ asset }) => !asset);
					if (!assets.length) return throwError(() => failed[0].error);
					// The ones that arrived are put in all the same. Chosen again, they would be in the library twice.
					if (this.variantId() === variantId) this.notUploaded.set(failed.map(({ file }) => file.name));
					this.keep(assets);
					return this.rewritten(variantId, (ids) => [...ids, ...assets.map((asset) => asset.id as ID)]);
				})
			)
		);
	}

	protected makePrimary({ media }: IMediaImage): void {
		this.write((variantId) => this.rewritten(variantId, (ids) => ids, media.imageAssetId));
	}

	protected move({ media }: IMediaImage, step: -1 | 1): void {
		this.write((variantId) =>
			this.rewritten(variantId, (ids) => moved(ids, ids.indexOf(media.imageAssetId), step))
		);
	}

	protected remove({ media }: IMediaImage): void {
		this.write((variantId) => this.rewritten(variantId, (ids) => ids.filter((id) => id !== media.imageAssetId)));
	}

	/** The set is read again before it is written whole, so an image added meanwhile by somebody else stays. */
	private rewritten(variantId: ID, next: (ids: ID[]) => ID[], primary?: ID): Observable<IVariantMedia[]> {
		return this.api.variantMedia(variantId).pipe(
			switchMap((rows) => {
				const ids = next(inOrder(rows).map(({ imageAssetId }) => imageAssetId));
				const main = primary ?? rows.find(({ isPrimary }) => isPrimary)?.imageAssetId;
				return this.api.replaceVariantMedia(variantId, ids, main);
			})
		);
	}

	private write(request: (variantId: ID) => Observable<IVariantMedia[]>): void {
		if (this.change.saving()) return;
		const variantId = this.variantId();
		this.notUploaded.set([]);
		this.change.run(request(variantId), (rows) => {
			if (this.variantId() === variantId) this.read.put(rows);
		});
	}

	/** Reads the images that were not read yet. One that cannot be read leaves its place empty, not the panel. */
	private loadImages(ids: ID[]): void {
		const missing = ids.filter((id) => !this.loaded().has(id));
		if (!missing.length) return;
		forkJoin(missing.map((id) => defer(() => this.assets.getById(id)).pipe(catchError(() => of(null))))).subscribe(
			(assets) => this.keep(assets.filter((asset): asset is IImageAsset => !!asset))
		);
	}

	private keep(assets: IImageAsset[]): void {
		this.loaded.update(
			(loaded) => new Map([...loaded, ...assets.map((asset) => [asset.id as ID, asset] as const)])
		);
	}
}
