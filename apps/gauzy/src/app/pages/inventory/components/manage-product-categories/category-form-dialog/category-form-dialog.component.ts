import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, Input, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import type { IImageAsset, IProductCategoryTranslatable, IProductCategoryTranslation } from '@gauzy/contracts';
import { ID, LanguagesEnum, PermissionsEnum } from '@gauzy/contracts';
import { ImageAssetService, ProductCategoryService, Store } from '@gauzy/ui-core/core';
import { LanguageSelectorModule } from '@gauzy/ui-core/shared';
import { ICategoryRow, possibleParents } from './category-parents';

/** The folder of the image library the pictures of the categories are in. */
const IMAGE_FOLDER = 'inventory_product_category_pictures';

/** What a category is called and how it is described in one language. */
interface ICategoryText {
	name: string;
	description: string;
}

const NO_TEXT: ICategoryText = { name: '', description: '' };

/** The members the API takes beyond the ones the shared model names. */
type ICategoryPlace = Pick<ICategoryRow, 'parentId' | 'sortOrder'>;

/**
 * Makes a product category, or changes one: where it stands in the tree, its picture, and its name and description
 * in every language. Closes with the name of the category once it is saved.
 */
@Component({
	selector: 'ngx-category-form-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		LanguageSelectorModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		ReactiveFormsModule,
		TranslatePipe
	],
	providers: [ImageAssetService, ProductCategoryService],
	// The dialog of the app would close on Escape also while the answer is awaited.
	host: { '(document:keyup.escape)': 'cancel()' },
	templateUrl: './category-form-dialog.component.html',
	styleUrl: './category-form-dialog.component.scss'
})
export class CategoryFormDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<CategoryFormDialogComponent>;
	private readonly categories = inject(ProductCategoryService);
	private readonly images = inject(ImageAssetService);
	private readonly store = inject(Store);
	private readonly translate = inject(TranslateService);

	/** The category to change, with the texts of all its languages; none for a new one. */
	@Input() category: (IProductCategoryTranslatable & ICategoryPlace) | null = null;

	/** Adding to the image library is a permission of its own. */
	protected readonly mayUpload = this.store.hasAnyPermission(
		PermissionsEnum.ALL_ORG_EDIT,
		PermissionsEnum.MEDIA_GALLERY_ADD
	);

	protected readonly form = inject(FormBuilder).nonNullable.group({
		parentId: [null as ID | null],
		sortOrder: [0, [Validators.required, Validators.min(0), Validators.pattern(/^\d+$/)]]
	});
	protected readonly rows = signal<readonly ICategoryRow[]>([]);
	private readonly editedId = signal<ID | null>(null);
	protected readonly parents = computed(() => possibleParents(this.rows(), this.editedId()));

	protected readonly language = signal<string>(this.store.preferredLanguage || LanguagesEnum.ENGLISH);
	private readonly texts = signal<ReadonlyMap<string, ICategoryText>>(new Map());
	protected readonly text = computed(() => this.texts().get(this.language()) ?? NO_TEXT);
	/** The languages the category has a name in, in words. */
	protected readonly named = computed(() => this.languageNames(this.namedCodes()));
	private readonly namedCodes = computed(() =>
		[...this.texts()].filter(([, { name }]) => name.trim()).map(([code]) => code)
	);

	protected readonly imageUrl = signal<string | null>(null);
	/** The picture put in or taken out; `undefined` while it is the one the category came with. */
	private image: IImageAsset | null | undefined;

	/** A save or an upload is under way; the next one waits for it. */
	protected readonly busy = signal(false);
	/** The category itself is on its way. */
	protected readonly saving = signal(false);
	protected readonly wantsName = signal(false);
	protected readonly refusal = signal<{ key: string; detail: string } | null>(null);

	ngOnInit(): void {
		const { category } = this;
		if (category) {
			this.editedId.set(category.id ?? null);
			this.form.reset({ parentId: category.parentId ?? null, sortOrder: category.sortOrder ?? 0 });
			this.imageUrl.set(category.imageUrl || null);
			const translations = (category.translations ?? []) as IProductCategoryTranslation[];
			this.texts.set(
				new Map(
					translations.map(({ languageCode, name, description }) => [
						languageCode,
						{ name: name ?? '', description: description ?? '' }
					])
				)
			);
		}
		void this.loadParents();
	}

	protected chooseLanguage(code: unknown): void {
		if (typeof code === 'string' && code) this.language.set(code);
	}

	/** Every language keeps what was typed while another one is open. */
	protected write(change: Partial<ICategoryText>): void {
		const language = this.language();
		this.wantsName.set(false);
		this.texts.update((texts) => new Map(texts).set(language, { ...(texts.get(language) ?? NO_TEXT), ...change }));
	}

	protected async upload(field: HTMLInputElement): Promise<void> {
		const file = field.files?.[0];
		// The same file can be chosen again after a refusal.
		field.value = '';
		if (!file) return;
		await this.run('INVENTORY_PAGE.COULD_NOT_UPLOAD_IMAGE', async () => {
			this.image = await this.images.upload(file, IMAGE_FOLDER, this.scope());
			this.imageUrl.set(this.image.fullUrl || this.image.thumbUrl || null);
		});
	}

	protected removeImage(): void {
		this.image = null;
		this.imageUrl.set(null);
	}

	protected async save(): Promise<void> {
		const isNamed = this.checkNames();
		if (this.form.invalid || !isNamed) {
			this.form.markAllAsTouched();
			return;
		}
		await this.run('INVENTORY_PAGE.CATEGORY_NOT_SAVED', async () => {
			this.saving.set(true);
			const change = this.value();
			// The page takes a close without a name for a cancel, and a name that was emptied leaves its language behind.
			// It is the name that is sent: the field can be typed in until the answer is there.
			const nameIn = (code: string) => this.texts().get(code)?.name.trim();
			const name = nameIn(this.store.preferredLanguage) || nameIn(this.namedCodes()[0]);
			await (this.category
				? this.categories.update({ ...change, id: this.category.id })
				: this.categories.create(change));
			this.ref.close(name);
		});
	}

	/** Not while a category is being saved: the page takes it for a cancel, and the list would lack the category. */
	protected cancel(): void {
		if (!this.saving()) this.ref.close();
	}

	/** Without the others the category can still be changed where it stands, so a failed read is not in the way. */
	private async loadParents(): Promise<void> {
		try {
			const { items } = await firstValueFrom(this.categories.getAllTranslated(this.scope()));
			this.rows.set(items);
		} catch {
			this.form.controls.parentId.disable();
		}
	}

	/**
	 * A category needs a name in some language, and in each one it is described in. Opens the language that lacks
	 * its name, where there is one.
	 */
	private checkNames(): boolean {
		const unnamed = [...this.texts()].find(([, { name, description }]) => description.trim() && !name.trim());
		if (unnamed) this.language.set(unnamed[0]);
		const isNamed = !unnamed && this.namedCodes().length > 0;
		this.wantsName.set(!isNamed);
		return isNamed;
	}

	private value(): IProductCategoryTranslatable & ICategoryPlace {
		const scope = this.scope();
		const { parentId, sortOrder } = this.form.getRawValue();
		const translations = this.namedCodes().map((code) => {
			const { name, description } = this.texts().get(code) ?? NO_TEXT;
			return {
				...scope,
				languageCode: code as LanguagesEnum,
				name: name.trim(),
				description: description.trim()
			};
		});
		return {
			...scope,
			parentId,
			sortOrder: Number(sortOrder),
			translations,
			// Left out while the picture is the same: the API keeps what a change does not name.
			...(this.image ? { imageId: this.image.id } : {}),
			...(this.image === null ? { imageId: null, imageUrl: null } : {})
		} as IProductCategoryTranslatable & ICategoryPlace;
	}

	private scope(): { organizationId?: ID; tenantId?: ID } {
		return { organizationId: this.store.selectedOrganization?.id, tenantId: this.store.user?.tenantId };
	}

	private languageNames(codes: readonly string[]): string {
		const names = new Intl.DisplayNames([this.translate.getCurrentLang() || LanguagesEnum.ENGLISH], {
			type: 'language'
		});
		return codes.map((code) => names.of(code) ?? code).join(', ');
	}

	private async run(refusedKey: string, work: () => Promise<void>): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		this.refusal.set(null);
		try {
			await work();
		} catch (error) {
			this.refusal.set({ key: refusedKey, detail: messageOf(error) });
		} finally {
			this.busy.set(false);
			this.saving.set(false);
		}
	}
}

/** The API's own words, where it gave any. */
function messageOf(error: unknown): string {
	const message: unknown = error instanceof HttpErrorResponse ? error.error?.message : null;
	if (Array.isArray(message)) return message.join(', ');
	return typeof message === 'string' ? message : '';
}
