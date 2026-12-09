import '../../core/entities/internal';

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ID, ReactionEntityEnum } from '@gauzy/contracts';
import { RequestContext } from '../../core/context/request-context';
import {
	CustomEmoji,
	ImageAsset,
	Organization,
	Reaction,
	Tenant,
	User,
	UserOrganization
} from '../../core/entities/internal';
import { insertRow } from '../../database/testing/insert-row';
import { CustomEmojiService, MAX_CUSTOM_EMOJI_BYTES } from './custom-emoji.service';

/** Booting the whole entity graph on SQLite takes a while. */
const TIMEOUT = 600_000;

const TENANT = '64391100-0000-4000-8000-000000000001';
const ACME = '64391100-0000-4000-8000-000000000002';
const GLOBEX = '64391100-0000-4000-8000-000000000003';
/** A member of Acme, who signs in to Acme. */
const MARIE = '64391100-0000-4000-8000-000000000010';
const PARTY = '64391100-0000-4000-8000-000000000020';
const WAVE = '64391100-0000-4000-8000-000000000021';
const GLOBEX_LOGO = '64391100-0000-4000-8000-000000000022';
const POSTER = '64391100-0000-4000-8000-000000000023';
const COMMENT = '64391100-0000-4000-8000-000000000030';

describe('CustomEmojiService on SQLite', () => {
	let dataSource: DataSource;
	let service: CustomEmojiService;
	/** Whether the caller is a tenant admin, who reaches every organization of the tenant. */
	let tenantAdmin = false;

	/** The error a call fails with. */
	async function failureOf(call: () => Promise<unknown>): Promise<unknown> {
		try {
			await call();
		} catch (error) {
			return error;
		}
		throw new Error('The call did not fail.');
	}

	async function asTenantAdmin<T>(call: () => Promise<T>): Promise<T> {
		tenantAdmin = true;
		try {
			return await call();
		} finally {
			tenantAdmin = false;
		}
	}

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockImplementation(() => TENANT);
		jest.spyOn(RequestContext, 'currentUserId').mockImplementation(() => MARIE);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockImplementation(() => ACME);
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation(() => tenantAdmin);
		const { coreEntities } = require('../../core/entities');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: true,
			entities: coreEntities,
			logging: false
		});
		await dataSource.initialize();

		await insertRow(dataSource, Tenant, { id: TENANT, name: 'Acme' });
		await insertRow(dataSource, Organization, { id: ACME, tenantId: TENANT, name: 'Acme Studio' });
		await insertRow(dataSource, Organization, { id: GLOBEX, tenantId: TENANT, name: 'Globex' });
		await insertRow(dataSource, User, { id: MARIE, tenantId: TENANT, email: 'marie@example.com' });
		await insertRow(dataSource, UserOrganization, { tenantId: TENANT, organizationId: ACME, userId: MARIE });
		const picture = (id: ID, organizationId: ID | null, size: number) =>
			insertRow(dataSource, ImageAsset, { id, tenantId: TENANT, organizationId, url: `${id}.png`, size });
		await picture(PARTY, ACME, 12_000);
		await picture(WAVE, null, 9_000);
		await picture(GLOBEX_LOGO, GLOBEX, 8_000);
		await picture(POSTER, ACME, MAX_CUSTOM_EMOJI_BYTES + 1);

		service = new CustomEmojiService(dataSource.getRepository(CustomEmoji) as never);
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
		jest.restoreAllMocks();
	});

	describe('shortcode unique per organization', () => {
		it('adds :party: to Acme once, and to Globex as its own', async () => {
			const party = await service.create({ organizationId: ACME, shortcode: 'party', fileId: PARTY });
			expect(party).toMatchObject({
				organizationId: ACME,
				shortcode: 'party',
				fileId: PARTY,
				isArchived: false,
				archivedAt: null
			});

			const again = await failureOf(() =>
				service.create({ organizationId: ACME, shortcode: 'party', fileId: WAVE })
			);
			expect(again).toBeInstanceOf(ConflictException);
			expect((again as Error).message).toBe(':party: is taken in this organization. Choose another shortcode.');

			const globex = await asTenantAdmin(() =>
				service.create({ organizationId: GLOBEX, shortcode: 'party', fileId: GLOBEX_LOGO })
			);
			expect(globex).toMatchObject({ organizationId: GLOBEX, shortcode: 'party' });
			expect((await service.findAll({ organizationId: ACME })).map((emoji) => emoji.id)).toEqual([party.id]);
		});

		it('takes a picture of the organization or of none, of 256 KB at most', async () => {
			const otherOrganization = await failureOf(() =>
				service.create({ organizationId: ACME, shortcode: 'globex', fileId: GLOBEX_LOGO })
			);
			const tooLarge = await failureOf(() =>
				service.create({ organizationId: ACME, shortcode: 'poster', fileId: POSTER })
			);
			const shared = await service.create({ organizationId: ACME, shortcode: 'wave', fileId: WAVE });

			expect(otherOrganization).toBeInstanceOf(BadRequestException);
			expect(tooLarge).toBeInstanceOf(BadRequestException);
			expect(shared.fileId).toBe(WAVE);
		});

		it('refuses a picture whose size is unknown, which the 256 KB limit cannot be checked against', async () => {
			const unsized = '64391100-0000-4000-8000-000000000025';
			await insertRow(dataSource, ImageAsset, {
				id: unsized,
				tenantId: TENANT,
				organizationId: ACME,
				url: 'big.gif'
			});

			const refusal = await failureOf(() =>
				service.create({ organizationId: ACME, shortcode: 'unsized', fileId: unsized })
			);

			expect(refusal).toBeInstanceOf(BadRequestException);
			expect((refusal as Error).message).toBe('Upload the picture of the emoji as a file: its size is unknown.');
		});

		it('keeps Marie, a member of Acme only, out of Globex', async () => {
			const [globexParty] = await asTenantAdmin(() => service.findAll({ organizationId: GLOBEX }));

			expect(await failureOf(() => service.findAll({ organizationId: GLOBEX }))).toBeInstanceOf(
				ForbiddenException
			);
			expect(await failureOf(() => service.findOne(globexParty.id))).toBeInstanceOf(NotFoundException);
			expect(await failureOf(() => service.archive(globexParty.id))).toBeInstanceOf(NotFoundException);
		});
	});

	describe('an archived emoji stays on old reactions', () => {
		it('leaves the picker, keeps every reaction that used it, and keeps its shortcode', async () => {
			const tada = await service.create({ organizationId: ACME, shortcode: 'tada', fileId: PARTY });
			await insertRow(dataSource, Reaction, {
				tenantId: TENANT,
				organizationId: ACME,
				entity: ReactionEntityEnum.Comment,
				entityId: COMMENT,
				emoji: ':tada:'
			});

			const archived = await service.archive(tada.id);
			expect(archived.isArchived).toBe(true);
			expect(archived.archivedAt).toBeInstanceOf(Date);
			expect((await service.archive(tada.id)).archivedAt).toEqual(archived.archivedAt);

			const picker = await service.findAll({ organizationId: ACME });
			expect(picker.map((emoji) => emoji.shortcode)).not.toContain('tada');
			const everything = await service.findAll({ organizationId: ACME, includeArchived: true });
			expect(everything.find((emoji) => emoji.shortcode === 'tada')).toMatchObject({
				id: tada.id,
				fileId: PARTY,
				isArchived: true
			});

			const reactions = await dataSource.getRepository(Reaction).find({ where: { entityId: COMMENT } });
			expect(reactions.map((reaction) => reaction.emoji)).toEqual([':tada:']);
			expect(
				await failureOf(() => service.create({ organizationId: ACME, shortcode: 'tada', fileId: WAVE }))
			).toBeInstanceOf(ConflictException);
		});

		it('keeps an emoji whose picture was deleted, without its picture', async () => {
			const spare = '64391100-0000-4000-8000-000000000024';
			await insertRow(dataSource, ImageAsset, {
				id: spare,
				tenantId: TENANT,
				organizationId: ACME,
				url: 'spare.png',
				size: 1_000
			});
			const emoji = await service.create({ organizationId: ACME, shortcode: 'spare', fileId: spare });

			await dataSource.createQueryBuilder().delete().from(ImageAsset).where({ id: spare }).execute();

			expect(await service.findOne(emoji.id)).toMatchObject({ shortcode: 'spare', fileId: null, imageUrl: null });
		});
	});
});
