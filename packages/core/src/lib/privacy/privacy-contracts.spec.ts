import { Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
	IErasureResult,
	IPackageWriter,
	IPersonalDataHandler,
	IPrivacyRecordRef,
	IRetentionContext,
	IRetentionResult,
	IRetentionSource,
	ISubjectRef,
	PrivacyAction,
	RETENTION_KEEP,
	RetentionAction,
	RetentionSourceCategory,
	SubjectKind
} from '@gauzy/contracts';
import {
	PERSONAL_DATA_HANDLERS,
	personalDataHandlersOf,
	providePersonalDataHandlers,
	registerPersonalDataHandlers
} from './personal-data-handlers';
import {
	isRetentionPeriod,
	provideRetentionSources,
	RETENTION_SOURCES,
	RetentionSources,
	retentionSourcesOf
} from './retention-sources';

/** A log a package keeps, as that package would declare it. */
@Injectable()
class VisitLogSource implements IRetentionSource {
	readonly kind: string = 'VisitLog';
	readonly labels = { en: 'Visits' };
	readonly category = RetentionSourceCategory.LOG;
	readonly defaultKeepFor: string = RETENTION_KEEP;
	readonly anchors: string[] = ['createdAt'];
	readonly actions: RetentionAction[] = [RetentionAction.DELETE];

	async count(_context: IRetentionContext): Promise<number> {
		return 0;
	}

	async apply(_context: IRetentionContext, _slice: number): Promise<IRetentionResult> {
		return { matched: 0, applied: 0, skippedHeld: 0, done: true };
	}
}

@Injectable()
class DraftSource extends VisitLogSource {
	override readonly kind = 'Draft';
	override readonly defaultKeepFor = 'P180D';
}

/** Where a package keeps what it knows of a visitor. */
@Injectable()
class VisitorHandler implements IPersonalDataHandler {
	readonly key: string = 'visits.visitor';
	readonly subjectKinds = [SubjectKind.CONTACT_PERSON];
	readonly recordType = 'Visit';

	async find(_subject: ISubjectRef): Promise<IPrivacyRecordRef[]> {
		return [{ recordType: 'Visit', id: 'visit-1' } as unknown as IPrivacyRecordRef];
	}

	async export(_subject: ISubjectRef, writer: IPackageWriter): Promise<void> {
		await writer.addRecords('Visit', [{ id: 'visit-1' }]);
	}

	async erase(_subject: ISubjectRef, refs: IPrivacyRecordRef[]): Promise<IErasureResult[]> {
		return refs.map((ref) => ({ ref, action: PrivacyAction.DELETE }));
	}
}

@Injectable()
class GuestHandler extends VisitorHandler {
	override readonly key = 'visits.guest';
}

const source = (overrides: Partial<IRetentionSource> = {}): IRetentionSource =>
	Object.assign(new VisitLogSource(), overrides);
const handler = (overrides: Partial<IPersonalDataHandler> = {}): IPersonalDataHandler =>
	Object.assign(new VisitorHandler(), overrides);

describe('a package that declares what it keeps, with nothing else of privacy loaded', () => {
	/** The module of the owner: it registers its handler while it runs. */
	@Module({ providers: [VisitLogSource, VisitorHandler], exports: [VisitLogSource] })
	class VisitsModule implements OnModuleInit, OnModuleDestroy {
		private release: () => void;

		constructor(private readonly visitors: VisitorHandler) {}

		onModuleInit(): void {
			this.release = registerPersonalDataHandlers([this.visitors]);
		}

		onModuleDestroy(): void {
			this.release();
		}
	}

	it('declares a kind and a handler, and takes the handler back when it stops', async () => {
		const module = await Test.createTestingModule({
			imports: [VisitsModule],
			providers: [provideRetentionSources([VisitLogSource])]
		}).compile();
		await module.init();

		expect(module.get<IRetentionSource[]>(RETENTION_SOURCES)).toEqual([module.get(VisitLogSource)]);

		const [visitors] = personalDataHandlersOf();
		const subject: ISubjectRef = { tenantId: 'tenant-1', kind: SubjectKind.CONTACT_PERSON, email: 'j@example.com' };
		const refs = await visitors.find(subject);
		await expect(visitors.erase(subject, refs, undefined)).resolves.toEqual([
			{ ref: refs[0], action: PrivacyAction.DELETE }
		]);

		await module.close();

		expect(personalDataHandlersOf()).toEqual([]);
	});
});

describe('RETENTION_SOURCES', () => {
	it('is nothing while nobody binds one', () => {
		expect(retentionSourcesOf(undefined)).toEqual([]);
		expect(retentionSourcesOf(null)).toEqual([]);
		expect(retentionSourcesOf([])).toEqual([]);
	});

	it('is one source, or a list in order', () => {
		const [first, second] = [source(), source({ kind: 'Draft' })];

		expect(retentionSourcesOf(first)).toEqual([first]);
		expect(retentionSourcesOf([first, second])).toEqual([first, second]);
	});

	it('takes an anchor as long as its column', () => {
		expect(retentionSourcesOf(source({ anchors: ['x'.repeat(64)] }))).toHaveLength(1);
	});

	it.each([
		['two sources of one kind', [source(), source()], 'Two retention sources declare the kind "VisitLog".'],
		['no kind', source({ kind: '' }), 'is not a retention kind'],
		['a kind longer than its column', source({ kind: 'x'.repeat(97) }), 'is not a retention kind'],
		['a period that is not one', source({ defaultKeepFor: '180 days' }), 'neither KEEP nor an ISO 8601 period'],
		['no anchor', source({ anchors: [] }), 'declares no anchor or no action'],
		['no action', source({ actions: [] }), 'declares no anchor or no action'],
		['an anchor without a name', source({ anchors: ['createdAt', ''] }), 'an anchor has 1 to 64 characters'],
		['an anchor longer than its column', source({ anchors: ['x'.repeat(65)] }), 'an anchor has 1 to 64 characters']
	])('refuses %s', (_what, bound: RetentionSources, message) => {
		expect(() => retentionSourcesOf(bound)).toThrow(message);
	});

	it('joins the sources of several packages', async () => {
		const module = await Test.createTestingModule({
			providers: [VisitLogSource, DraftSource, provideRetentionSources([VisitLogSource, DraftSource])]
		}).compile();

		const kinds = module.get<IRetentionSource[]>(RETENTION_SOURCES).map(({ kind }) => kind);

		expect(kinds).toEqual(['VisitLog', 'Draft']);
	});

	it('stops the boot when a declaration cannot be used', async () => {
		await expect(
			Test.createTestingModule({
				providers: [VisitLogSource, provideRetentionSources([VisitLogSource, VisitLogSource])]
			}).compile()
		).rejects.toThrow('Two retention sources declare the kind "VisitLog".');
	});
});

describe('isRetentionPeriod', () => {
	it.each([RETENTION_KEEP, 'P180D', 'P1Y', 'P1Y6M', 'P4W', 'PT24H', 'P1DT12H'])('takes %s', (period) => {
		expect(isRetentionPeriod(period)).toBe(true);
	});

	it.each(['', 'keep', 'P', 'PT', 'P1DT', 'P0D', '180D', 'P-1D', 'P1D ', 'P1000000000000000D', 30, null, undefined])(
		'refuses %p',
		(period) => {
			expect(isRetentionPeriod(period)).toBe(false);
		}
	);
});

describe('PERSONAL_DATA_HANDLERS and registerPersonalDataHandlers', () => {
	const releases: (() => void)[] = [];
	const register = (...handlers: IPersonalDataHandler[]): (() => void) => {
		const release = registerPersonalDataHandlers(handlers);
		releases.push(release);
		return release;
	};

	afterEach(() => releases.splice(0).forEach((release) => release()));

	it('is nothing while no package declares one', () => {
		expect(personalDataHandlersOf()).toEqual([]);
		expect(personalDataHandlersOf(null)).toEqual([]);
	});

	it('reads the registered handlers, then the bound ones', () => {
		const [registered, bound] = [handler(), handler({ key: 'orders.buyer' })];
		register(registered);

		expect(personalDataHandlersOf([bound])).toEqual([registered, bound]);
		expect(personalDataHandlersOf(bound)).toEqual([registered, bound]);
	});

	it('reads a handler once that is registered and bound', () => {
		const both = handler();
		register(both);

		expect(personalDataHandlersOf([both])).toEqual([both]);
	});

	it('takes back only the handlers that were registered together', () => {
		const first = handler();
		const release = register(first);
		const second = handler({ key: 'orders.buyer' });
		register(second);

		release();

		expect(personalDataHandlersOf()).toEqual([second]);
	});

	it('takes back what was registered, also when the list it came in has changed since', () => {
		const [first, second] = [handler(), handler({ key: 'orders.buyer' })];
		const list = [first];
		const release = registerPersonalDataHandlers(list);
		register(second);

		list.splice(0, 1, second);
		release();

		expect(personalDataHandlersOf()).toEqual([second]);
	});

	it('refuses a key that is taken, and registers none of the handlers it came with', () => {
		register(handler());

		expect(() => register(handler({ key: 'orders.buyer' }), handler())).toThrow(
			'Two personal data handlers share the key "visits.visitor".'
		);
		expect(personalDataHandlersOf()).toHaveLength(1);
		expect(() => personalDataHandlersOf([handler()])).toThrow('share the key');
	});

	it.each([
		['no key', { key: '' }],
		['no kind of subject', { subjectKinds: [] }]
	])('refuses a handler with %s', (_what, overrides) => {
		expect(() => register(handler(overrides))).toThrow('needs a key and at least one kind of subject');
	});

	it('joins the handlers of several packages', async () => {
		const module = await Test.createTestingModule({
			providers: [VisitorHandler, GuestHandler, providePersonalDataHandlers([VisitorHandler, GuestHandler])]
		}).compile();

		const bound = module.get<IPersonalDataHandler[]>(PERSONAL_DATA_HANDLERS);

		expect(personalDataHandlersOf(bound).map(({ key }) => key)).toEqual(['visits.visitor', 'visits.guest']);
	});
});
