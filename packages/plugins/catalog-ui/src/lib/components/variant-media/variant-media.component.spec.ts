jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());

import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { ImageAssetService } from '@gauzy/ui-core/core';
import { IVariantMedia } from '../../models/catalog.model';
import { ALL_PERMISSIONS, apiError, render, SCOPE } from '../../testing/catalog-fixtures';
import { VariantMediaComponent } from './variant-media.component';

function media(imageAssetId: string, position: number, isPrimary = false): IVariantMedia {
	return { imageAssetId, position, isPrimary } as IVariantMedia;
}

describe('The images of a variant', () => {
	function open(rows: IVariantMedia[], permissions = ALL_PERMISSIONS) {
		const api = {
			variantMedia: jest.fn(() => of(rows)),
			replaceVariantMedia: jest.fn((_id: string, ids: string[], primary?: string) =>
				of(ids.map((id, position) => media(id, position, id === (primary ?? ids[0]))))
			)
		};
		const assets = {
			getById: jest.fn(async (id: string) => ({ id, name: `${id}.png`, thumbUrl: `/thumbs/${id}.png` })),
			upload: jest.fn(async (file: File) => ({
				id: `new-${file.name}`,
				name: file.name,
				fullUrl: `/${file.name}`
			}))
		};
		TestBed.overrideComponent(VariantMediaComponent, {
			set: { providers: [{ provide: ImageAssetService, useValue: assets }] }
		});
		const page = render(VariantMediaComponent, { api, permissions, inputs: { variantId: 'mug-red' } });
		const order = () =>
			[...(page.find('images')?.querySelectorAll(':scope > li') ?? [])].map((one) =>
				one.getAttribute('data-test')?.replace('image-', '')
			);
		return { api, assets, page, order };
	}

	it('are shown in their order, the main one marked', async () => {
		const { page, order } = open([media('back', 1), media('front', 0, true)]);
		await page.fixture.whenStable();
		page.settle();
		expect(order()).toEqual(['front', 'back']);
		expect(page.find('primary', page.find('image-front') as Element)).not.toBeNull();
		expect(page.find('image-back')?.querySelector('img')?.getAttribute('src')).toBe('/thumbs/back.png');
	});

	it('keep the main one when they change places', () => {
		const { api, page, order } = open([media('front', 0, true), media('back', 1)]);
		page.click('down', page.find('image-front'));
		expect(api.replaceVariantMedia).toHaveBeenCalledWith('mug-red', ['back', 'front'], 'front');
		expect(order()).toEqual(['back', 'front']);
	});

	it('get another main one', () => {
		const { api, page } = open([media('front', 0, true), media('back', 1)]);
		page.click('make-primary', page.find('image-back'));
		expect(api.replaceVariantMedia).toHaveBeenCalledWith('mug-red', ['front', 'back'], 'back');
		expect(page.find('primary', page.find('image-back') as Element)).not.toBeNull();
	});

	/** Chooses two files for upload. */
	async function choose(page: ReturnType<typeof open>['page']): Promise<File[]> {
		const files = [new File(['x'], 'side.png'), new File(['y'], 'top.png')];
		const field = page.find('upload') as HTMLInputElement;
		Object.defineProperty(field, 'files', { value: files, configurable: true });
		field.dispatchEvent(new Event('change'));
		await page.fixture.whenStable();
		page.settle();
		return files;
	}

	it('are added when they arrive although another one does not, which is named', async () => {
		const { api, assets, page, order } = open([media('front', 0, true)]);
		assets.upload.mockRejectedValueOnce(apiError(413, 'Too big.'));
		await choose(page);
		expect(api.replaceVariantMedia).toHaveBeenCalledWith('mug-red', ['front', 'new-top.png'], 'front');
		expect(order()).toEqual(['front', 'new-top.png']);
		expect(page.text('not-uploaded')).toBe('Not uploaded: side.png');
		page.click('down', page.find('image-front'));
		expect(page.find('not-uploaded')).toBeNull();
	});

	it('stay as they were, with the reason, when none arrives', async () => {
		const { api, assets, page, order } = open([media('front', 0, true)]);
		assets.upload.mockRejectedValue(apiError(413, 'Too big.'));
		await choose(page);
		expect(api.replaceVariantMedia).not.toHaveBeenCalled();
		expect(order()).toEqual(['front']);
		expect(page.text('refused')).toBe('The change was not saved. Too big.');
	});

	it('are uploaded into the image library and added at the end', async () => {
		const { api, assets, page, order } = open([media('front', 0, true)]);
		const files = await choose(page);
		expect(assets.upload).toHaveBeenCalledWith(files[0], 'product_variants', SCOPE);
		expect(api.replaceVariantMedia).toHaveBeenCalledWith(
			'mug-red',
			['front', 'new-side.png', 'new-top.png'],
			'front'
		);
		expect(order()).toEqual(['front', 'new-side.png', 'new-top.png']);
	});

	it('are uploaded only by a person who may add to the image library', () => {
		const { page } = open([], [PermissionsEnum.PRODUCTS_VIEW, PermissionsEnum.PRODUCTS_EDIT]);
		expect(page.text('no-images')).toBe('This variant has no images of its own');
		expect(page.find('upload')).toBeNull();
	});
});
