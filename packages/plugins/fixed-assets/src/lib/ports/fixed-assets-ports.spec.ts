/**
 * The six ports as the plugin's services reach them: with nothing bound, with one bound by the installation's global
 * composition module, and what each no-op answers.
 */
import 'reflect-metadata';
import { Global, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { EntityManager } from 'typeorm';
import { AssetMaintenanceKind, DocumentAction, IAssetPostingFacts, IBusinessDocumentEngine } from '@gauzy/contracts';
import { FixedAssetsModule } from '../fixed-assets.module';
import { FixedAssetsPorts } from './fixed-assets-ports.service';
import {
	FIXED_ASSETS_APPROVALS,
	FIXED_ASSETS_DOCUMENTS,
	FIXED_ASSETS_FIELD_SERVICE,
	FIXED_ASSETS_INVOICING,
	FIXED_ASSETS_LEDGER,
	FIXED_ASSETS_STOCK,
	FixedAssetsPortName,
	IFixedAssetsDocumentsPort,
	IFixedAssetsStockPort
} from './fixed-assets.ports';
import { NO_OP_FIXED_ASSETS_PORTS } from './no-op-ports';

const PORTS: Array<[FixedAssetsPortName, symbol]> = [
	['ledger', FIXED_ASSETS_LEDGER],
	['stock', FIXED_ASSETS_STOCK],
	['invoicing', FIXED_ASSETS_INVOICING],
	['documents', FIXED_ASSETS_DOCUMENTS],
	['approvals', FIXED_ASSETS_APPROVALS],
	['fieldService', FIXED_ASSETS_FIELD_SERVICE]
];
const PORT_NAMES = PORTS.map(([name]) => name);

const SCOPE = { tenantId: 'acme', organizationId: 'acme-uk' };
const REPAIR = { type: 'asset_repair', id: 'repair-1', organizationId: SCOPE.organizationId };
const POSTING: IAssetPostingFacts = { currency: 'GBP', amounts: [] };
const MANAGER = {} as EntityManager;

/** A service of the plugin, written as the later ones are: it asks for the ports and for no token. */
@Injectable()
class RepairFixtureService {
	constructor(private readonly ports: FixedAssetsPorts) {}

	/** Takes one part from stock and says whether the repair posts. */
	async confirm() {
		const movement = await this.ports.stock.recordMovement({
			warehouseId: 'garage',
			variantId: 'brake-pad',
			quantity: '-1',
			kind: 'ISSUE',
			referenceType: REPAIR.type,
			referenceId: REPAIR.id
		});
		const posts = await this.ports.ledger.isPosting(SCOPE);
		return { movementId: movement?.movementId ?? null, posts };
	}
}

@Module({ imports: [FixedAssetsModule], providers: [RepairFixtureService], exports: [RepairFixtureService] })
class RepairFixtureModule {}

/** A stock ledger that knows one movement. */
class StockFixtureService implements IFixedAssetsStockPort {
	recordMovement = jest.fn(async () => ({ movementId: 'movement-1', quantityAfter: '3' }));
	readPositionBalance = jest.fn(async () => '4');
}

/** The composition point of an installation that has a stock ledger and nothing else. */
@Global()
@Module({
	providers: [StockFixtureService, { provide: FIXED_ASSETS_STOCK, useExisting: StockFixtureService }],
	exports: [FIXED_ASSETS_STOCK]
})
class StockCompositionFixtureModule {}

describe('fixed assets ports', () => {
	it('gives each port a token of its own, named after it', () => {
		const descriptions = PORTS.map(([, token]) => token.description);

		expect(new Set(descriptions).size).toBe(6);
		expect(Object.keys(NO_OP_FIXED_ASSETS_PORTS)).toEqual(PORT_NAMES);
		for (const description of descriptions) {
			expect(description).toMatch(/^FIXED_ASSETS_[A-Z_]+$/);
		}
	});

	it('resolves the plugin and its services with every port unbound', async () => {
		const module = await Test.createTestingModule({ imports: [RepairFixtureModule] }).compile();
		const ports = module.get(FixedAssetsPorts, { strict: false });

		expect(PORT_NAMES.filter((name) => ports.isBound(name))).toEqual([]);
		expect(await module.get(RepairFixtureService, { strict: false }).confirm()).toEqual({
			movementId: null,
			posts: false
		});
		await module.close();
	});

	it('uses the port the installation binds and leaves the others to their no-op', async () => {
		const module = await Test.createTestingModule({
			imports: [StockCompositionFixtureModule, RepairFixtureModule]
		}).compile();
		const ports = module.get(FixedAssetsPorts, { strict: false });

		expect(PORT_NAMES.filter((name) => ports.isBound(name))).toEqual(['stock']);
		expect(await module.get(RepairFixtureService, { strict: false }).confirm()).toEqual({
			movementId: 'movement-1',
			posts: false
		});
		expect(module.get(StockFixtureService, { strict: false }).recordMovement).toHaveBeenCalledTimes(1);
		await module.close();
	});

	it('hands each bound port to its own name', () => {
		const bound = PORT_NAMES.map((name) => ({ name }) as never);
		const ports = new FixedAssetsPorts(bound[0], bound[1], bound[2], bound[3], bound[4], bound[5]);

		expect(PORT_NAMES.map((name) => ports[name])).toEqual(bound);
		expect(PORT_NAMES.every((name) => ports.isBound(name))).toBe(true);
	});

	it('posts nothing, finds nothing and locks nothing without a ledger', async () => {
		const { ledger } = NO_OP_FIXED_ASSETS_PORTS;
		const request = {
			...SCOPE,
			document: REPAIR,
			action: DocumentAction.CONFIRM,
			postingDate: '2026-12-01',
			posting: POSTING
		};
		const subject = { type: 'asset_category', id: 'vehicles' };

		expect(await ledger.isPosting(SCOPE)).toBe(false);
		expect(await ledger.check(request)).toEqual([]);
		expect(await ledger.preview(request)).toBeNull();
		expect(await ledger.lockOn(SCOPE, '2026-12-01')).toBeNull();
		expect(await ledger.books(SCOPE)).toEqual([]);
		expect(await ledger.accounts(SCOPE, ['account-1'])).toEqual([]);
		await expect(ledger.resolveFinding({ ...SCOPE, checkKey: 'cost', subject })).resolves.toBeUndefined();
	});

	it('answers that nobody drafts an invoice, knows a bill, approves or visits', async () => {
		const { stock, invoicing, approvals, fieldService } = NO_OP_FIXED_ASSETS_PORTS;
		const subject = { recordType: 'asset_value_adjustment', recordId: 'impairment-1' };

		expect(await stock.readPositionBalance({ warehouseId: 'garage', variantId: 'brake-pad' })).toBeNull();
		expect(
			await invoicing.draftSaleInvoice({
				...SCOPE,
				disposalId: 'disposal-1',
				assetId: 'van',
				customerId: 'customer-1',
				description: 'Van',
				quantity: '1',
				unitPrice: '9000',
				currency: 'GBP',
				invoiceDate: '2026-12-01'
			})
		).toBeNull();
		expect(await invoicing.billLines(SCOPE, ['line-1'])).toEqual([]);
		expect(
			await approvals.requestApproval({
				...subject,
				organizationId: SCOPE.organizationId,
				title: 'Impairment of the van',
				idempotencyKey: 'impairment-1:1'
			})
		).toBeNull();
		expect(await approvals.status(subject)).toBeNull();
		await expect(approvals.withdraw(subject, 'Entered by mistake')).resolves.toBeUndefined();
		expect(
			await fieldService.requestVisit({
				...SCOPE,
				occurrenceId: 'occurrence-1',
				assetId: 'van',
				kind: AssetMaintenanceKind.INSPECTION,
				title: 'Yearly inspection',
				dueOn: '2027-01-04'
			})
		).toBeNull();
	});

	it('leaves numbering, lifecycle and links to the plugin without a document engine', async () => {
		const { documents } = NO_OP_FIXED_ASSETS_PORTS;

		expect(documents.register({} as never)).toBeUndefined();
		expect(await documents.track(MANAGER, {} as never)).toBeNull();
		expect(await documents.confirm(MANAGER, REPAIR, { version: 1 })).toBeNull();
		expect(await documents.cancel(MANAGER, REPAIR, { version: 1, reason: 'Entered twice' })).toBeNull();
		expect(await documents.preview(REPAIR, DocumentAction.CONFIRM)).toBeNull();
		expect(await documents.dependents(REPAIR)).toEqual([]);
		expect(await documents.flow(REPAIR)).toBeNull();
		expect(
			await documents.allocate(MANAGER, {
				documentType: 'asset',
				organizationId: SCOPE.organizationId,
				date: '2026-12-01'
			})
		).toBeNull();
	});

	it("takes the document engine's facade as it is", () => {
		const engine = { flow: async () => undefined } as unknown as IBusinessDocumentEngine<EntityManager>;
		const port: IFixedAssetsDocumentsPort = engine;

		expect(port).toBe(engine);
	});
});
