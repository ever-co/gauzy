/** This import must stay first: it loads the entities before a service pulls one of them. */
import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { ImageAssetCreateCommand } from './commands';
import { ImageAssetCreateHandler } from './commands/handlers/image-asset.create.handler';
import { ImageAssetService } from './image-asset.service';

/**
 * The storage signs a link to the file an image asset names, so an asset may only name a file of its own tenant, a web
 * address, or the file it already stores.
 */
const TENANT = '7a1d9e20-0000-4000-8000-00000000a001';
const OTHER_TENANT = '7a1d9e20-0000-4000-8000-00000000a002';
const ASSET = '7a1d9e20-0000-4000-8000-00000000e001';

const OWN_FILE = `uploads/image_assets/${TENANT}/image-1.png`;
const OTHER_FILE = `documents/${OTHER_TENANT}/7a1d9e20-0000-4000-8000-00000000b002/contract.pdf`;
const OLD_FILE = 'image_assets/file-1690000000-12.png';
const WEB_FILE = 'https://images.example.com/cover.png';

const REFUSED = [
	['a file of another tenant', OTHER_FILE],
	['a file reached through its own folder', `uploads/image_assets/${TENANT}/../../../${OTHER_FILE}`],
	['a file of no tenant', OLD_FILE]
];
const ACCEPTED = [
	['a file of its own', OWN_FILE],
	['a web address', WEB_FILE]
];

describe('ImageAssetService keeps an image to the files of its own tenant', () => {
	let service: ImageAssetService;
	let written: jest.SpyInstance[];

	beforeEach(() => {
		service = new ImageAssetService({} as never, {} as never);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ name: 'Marie' } as never);
		written = [
			jest.spyOn(TenantAwareCrudService.prototype, 'create').mockResolvedValue({ id: ASSET } as never),
			jest.spyOn(TenantAwareCrudService.prototype, 'update').mockResolvedValue({ id: ASSET } as never)
		];
		jest.spyOn(service, 'findOneOrFailByIdString').mockResolvedValue({
			success: true,
			record: { id: ASSET, url: OLD_FILE, thumb: null }
		} as never);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(REFUSED)('refuses a new image that names %s', async (_case, url) => {
		await expect(service.create({ url })).rejects.toThrow(BadRequestException);
		await expect(service.create({ url: WEB_FILE, thumb: url })).rejects.toThrow(BadRequestException);
		written.forEach((write) => expect(write).not.toHaveBeenCalled());
	});

	it.each(ACCEPTED)('stores a new image that names %s', async (_case, url) => {
		await expect(service.create({ url, thumb: url })).resolves.toEqual({ id: ASSET });
	});

	it('refuses to point an image at a file of another tenant', async () => {
		await expect(service.update(ASSET, { url: OTHER_FILE })).rejects.toThrow(BadRequestException);
		await expect(service.update(ASSET, { thumb: OTHER_FILE })).rejects.toThrow(BadRequestException);
		await expect(service.update({ name: 'cover' }, { url: OTHER_FILE })).rejects.toThrow(BadRequestException);
		written.forEach((write) => expect(write).not.toHaveBeenCalled());
	});

	it('renames an image whose file was stored before the folders carried the tenant', async () => {
		await expect(service.update(ASSET, { name: 'Cover', url: OLD_FILE })).resolves.toEqual({ id: ASSET });
		await expect(service.create({ id: ASSET, name: 'Cover', url: OLD_FILE })).resolves.toEqual({ id: ASSET });
	});

	it('changes an image without reading it when no file is named', async () => {
		await service.update(ASSET, { name: 'Cover' });
		expect(service.findOneOrFailByIdString).not.toHaveBeenCalled();
	});

	it('stores an upload under the name the storage gave it', async () => {
		jest.spyOn(service, 'findOneByIdString').mockResolvedValue({ id: ASSET, url: OLD_FILE } as never);
		const upload = new ImageAssetCreateCommand({ name: 'cover.png', url: OLD_FILE } as never);
		await expect(new ImageAssetCreateHandler(service).execute(upload)).resolves.toMatchObject({ id: ASSET });
	});
});
