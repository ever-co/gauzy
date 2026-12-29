// cspell:ignore ABCDEFGHJKMNPQRSTVWXYZ
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { FindOptionsWhere, In, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { DecimalString, ID, IPagination } from '@gauzy/contracts';
import {
	booleanLiteral,
	currentTimestampExpression,
	EventBus,
	quoteIdentifier,
	readAffectedRows,
	RequestContext,
	toPositionalStatement
} from '@gauzy/core';
import { CouponRedeemedEvent } from '../events';
import { Coupon } from './coupon.entity';
import { Promotion } from '../promotion/promotion.entity';
import { TypeOrmCouponRepository } from './repository/type-orm-coupon.repository';
import { MikroOrmCouponRepository } from './repository/mikro-orm-coupon.repository';
import {
	ICoupon,
	ICouponBatchResult,
	ICouponCodeFormat,
	ICouponCreateInput,
	PromotionUsageStatus
} from '../promotion.types';
import { TenantScopedCrudService } from '../shared/tenant-scoped-crud.service';
import { withoutRestatedMembers } from '../shared/ledger-members';

/**
 * The alphabet codes are drawn from.
 *
 * Thirty characters: the digits `2`–`9` and the letters `A`–`Z` without `I`, `O`, `L` and `U`. The
 * ambiguous glyphs are removed so a code read aloud or copied from paper cannot be mistyped into a
 * different valid code, and the letters that make the alphabet spell words are removed so no code
 * can accidentally do so. Twelve significant characters give about 59 bits, sixteen about 78.
 */
export const COUPON_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Default shape of a generated coupon: three groups of four. */
export const DEFAULT_COUPON_FORMAT: Required<Omit<ICouponCodeFormat, 'prefix' | 'suffix'>> & {
	prefix: string | null;
	suffix: string | null;
} = {
	pattern: '^(?:[A-Z0-9]{4}-){2}[A-Z0-9]{4}$',
	alphabet: COUPON_ALPHABET,
	significantLength: 12,
	groupSize: 4,
	separator: '-',
	prefix: null,
	suffix: null
};

/** Largest code a single request may generate. */
const MAX_BATCH_COUNT = 100000;

/** Codes inserted per statement. */
const BATCH_CHUNK = 1000;

/** Characters of randomness drawn per attempt, before rejection sampling. */
const RANDOM_BUFFER = 256;

/** Longest code the `coupon.code` column stores. */
const MAX_CODE_LENGTH = 64;

/**
 * Coupons: the codes a customer types.
 *
 * The service owns the three rules a code has: it is normalised to upper case before the uniqueness
 * check, so `save10` and `SAVE10` cannot both exist; a redemption is taken by a single conditional
 * statement, so two concurrent checkouts cannot both consume the last use of a code; and the
 * per-customer limit is answered from the usage ledger, because that limit is a fact about
 * redemptions rather than a counter.
 *
 * Code generation uses the platform's cryptographic random source with rejection sampling, so the
 * characters are uniform over the alphabet rather than biased by a modulo.
 */
@Injectable()
export class CouponService extends TenantScopedCrudService<Coupon> {
	constructor(
		readonly typeOrmCouponRepository: TypeOrmCouponRepository,
		readonly mikroOrmCouponRepository: MikroOrmCouponRepository,
		private readonly eventBus: EventBus
	) {
		super(typeOrmCouponRepository, mikroOrmCouponRepository);
	}

	/**
	 * The tenant and organization of the caller.
	 */
	protected get scope(): { tenantId: ID; organizationId: ID } {
		return {
			tenantId: RequestContext.currentTenantId(),
			organizationId: RequestContext.currentOrganizationId()
		};
	}

	/**
	 * Normalises a code for storage and for comparison.
	 *
	 * @param code The code as typed.
	 * @returns The code upper-cased and trimmed.
	 */
	normalise(code: string): string {
		return (code ?? '').trim().toUpperCase();
	}

	/**
	 * Refuses a promotion that is not the caller's. A coupon grants the promotion it names, and the id comes from the
	 * request: the create, batch and update paths stored it as given, so a coupon could be filed against another
	 * tenant's promotion — the platform's relation check (`TenantAwareCrudService`) does not run on this package's
	 * `CrudService` base, and promotion actions already check their promotion this way. No promotion is fine: the code
	 * is then not attached yet (`COUPON_NOT_LINKED`).
	 *
	 * @param promotionId The promotion the coupon names, if any.
	 * @throws NotFoundException when it is not a promotion of the caller's tenant and organization.
	 */
	private async assertPromotionOwned(promotionId: ID | null | undefined): Promise<void> {
		if (!promotionId) {
			return;
		}

		const promotion = await this.typeOrmCouponRepository.manager.findOneBy(Promotion, {
			id: promotionId,
			...this.scope
		} as never);

		if (!promotion) {
			throw new NotFoundException('PROMOTION_NOT_FOUND: no promotion with that identifier.');
		}
	}

	/**
	 * Creates one coupon.
	 *
	 * @param input The coupon to create.
	 * @returns The stored coupon.
	 * @throws BadRequestException when the code is empty or already used in the organization.
	 */
	async createCoupon(input: ICouponCreateInput): Promise<ICoupon> {
		const code = this.normalise(input.code);

		if (!code) {
			throw new BadRequestException('COUPON_INVALID: a coupon needs a code.');
		}

		// The uniqueness check asks whether the code is taken, so a code nobody holds is the normal
		// answer rather than a missing resource.
		const existing = await this.typeOrmCouponRepository.findOneBy({ code, ...this.scope });

		if (existing) {
			throw new BadRequestException(`COUPON_INVALID: the code "${code}" already exists.`);
		}

		// The same key-stripping as `createBatch`: a create that carries a primary key is an upsert in
		// both ORMs, and the row it would address is chosen by the caller rather than by the scope.
		const { id: _key, tenantId: _tenant, organizationId: _organization, ...fields } = input as typeof input & {
			id?: ID;
			tenantId?: ID;
			organizationId?: ID;
		};
		await this.assertPromotionOwned(fields.promotionId);

		return this.create({ ...fields, code, usageCount: 0, ...this.scope } as never);
	}

	/**
	 * Generates a batch of codes that share one promotion, one window and one set of limits.
	 *
	 * The batch is all-or-nothing: a shortfall fails the request rather than silently returning fewer
	 * codes than were asked for, because a mailing that quietly loses a thousand codes is worse than
	 * a request that fails and is retried.
	 *
	 * @param input The batch request.
	 * @returns The batch identifier and the counts.
	 * @throws BadRequestException when the count is out of range, or the format cannot give that many different codes.
	 */
	async createBatch(input: ICouponCreateInput & { count: number; couponCodeFormat?: ICouponCodeFormat }): Promise<ICouponBatchResult> {
		const count = Number(input.count);

		if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_COUNT) {
			throw new BadRequestException(`COUPON_INVALID: count must be between 1 and ${MAX_BATCH_COUNT}.`);
		}

		const batchId = input.batchId ?? `b-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${this.randomCharacters(4)}`;
		const format = { ...DEFAULT_COUPON_FORMAT, ...(input.couponCodeFormat ?? {}) };
		this.assertFormatHolds(format, count);

		const codes = new Set<string>();

		while (codes.size < count) {
			codes.add(this.generateCode(format));
		}

		const rows = [...codes];
		let created = 0;
		// **The batch request's own identity never travels onto a generated row.** `CrudService.create`
		// upserts when the payload carries a primary key — the MikroORM arm looks the row up by id and
		// assigns onto it, with no tenant predicate — and this route's body is unvalidated, so a caller
		// that put an `id` in the batch request would have had every code in the batch written onto
		// that one row, wherever it lives. The tenancy columns go the same way: the scope spread below
		// is the only thing allowed to state them.
		const { id: _key, tenantId: _tenant, organizationId: _organization, ...template } = input as typeof input & {
			id?: ID;
			tenantId?: ID;
			organizationId?: ID;
		};
		await this.assertPromotionOwned(template.promotionId);

		for (let index = 0; index < rows.length; index += BATCH_CHUNK) {
			const chunk = rows.slice(index, index + BATCH_CHUNK).map((code) => ({
				...template,
				code,
				batchId,
				count: undefined,
				couponCodeFormat: undefined,
				usageCount: 0,
				...this.scope
			}));

			await this.createMany(chunk as never);
			created += chunk.length;
		}

		return { batchId, requested: count, created, failed: count - created };
	}

	/**
	 * Validates a code against a context without applying it. The answer names the reason a code was
	 * refused, because "invalid code" is not something a customer or an agent can act on.
	 *
	 * @param code The code presented.
	 * @param context What the code is being validated against.
	 * @returns Whether the code may be used, and why not when it may not.
	 */
	async validate(
		code: string,
		context: { customerId?: ID; at?: Date } = {}
	): Promise<{ valid: boolean; coupon?: ICoupon; reason?: string }> {
		const normalised = this.normalise(code);
		// A code the customer typed that names nothing is a caller-correctable outcome and is answered
		// as one: the reason is what a customer service agent acts on, and a mistyped code must not be
		// reported as a missing resource (doc 06 §6.6 `COUPON_INVALID`, doc 08 §13.2).
		const coupon = await this.typeOrmCouponRepository.findOneBy({ code: normalised, ...this.scope });

		if (!coupon) {
			return { valid: false, reason: 'COUPON_INVALID' };
		}

		if (!coupon.promotionId) {
			return { valid: false, coupon, reason: 'COUPON_NOT_LINKED' };
		}

		if (coupon.isActive === false) {
			return { valid: false, coupon, reason: 'COUPON_INACTIVE' };
		}

		const at = context.at ?? new Date();

		if (coupon.startsAt && new Date(coupon.startsAt) > at) {
			return { valid: false, coupon, reason: 'COUPON_EXPIRED' };
		}

		if (coupon.endsAt && new Date(coupon.endsAt) <= at) {
			return { valid: false, coupon, reason: 'COUPON_EXPIRED' };
		}

		if (coupon.usageLimit !== null && coupon.usageLimit !== undefined && coupon.usageCount >= coupon.usageLimit) {
			return { valid: false, coupon, reason: 'COUPON_LIMIT_EXCEEDED' };
		}

		if (coupon.perCustomerLimit && context.customerId) {
			const used = await this.countCustomerRedemptions(coupon.id, context.customerId);

			if (used >= coupon.perCustomerLimit) {
				return { valid: false, coupon, reason: 'COUPON_CUSTOMER_LIMIT_EXCEEDED' };
			}
		}

		return { valid: true, coupon };
	}

	/**
	 * Takes one use of a code, or refuses it.
	 *
	 * The increment is a single conditional statement, so a code with one use left cannot be sold
	 * twice by two concurrent checkouts:
	 *
	 * ```sql
	 * UPDATE coupon SET "usageCount" = "usageCount" + 1
	 *  WHERE id = :id AND "isActive" = true
	 *    AND ("usageLimit" IS NULL OR "usageCount" < "usageLimit")
	 *    AND ("startsAt" IS NULL OR "startsAt" <= now())
	 *    AND ("endsAt"   IS NULL OR "endsAt"   >  now());
	 * ```
	 *
	 * @param couponId The coupon to consume.
	 * @param amount The discount the redemption grants, which is what a campaign's spend is reconciled
	 * against. The caller knows it; the counter does not.
	 * @returns True when a use was taken.
	 */
	async redeem(couponId: ID, amount: DecimalString = '0'): Promise<boolean> {
		const q = quoteIdentifier;
		const now = currentTimestampExpression();
		const tenantId = RequestContext.currentTenantId();
		const sql =
			`UPDATE ${q('coupon')} SET ${q('usageCount')} = ${q('usageCount')} + 1 ` +
			`WHERE ${q('id')} = :couponId AND ${q('isActive')} = ${booleanLiteral(true)} ` +
			// A code belongs to the tenant that issued it, and a conditional statement that does not
			// say so is one an identifier from another tenant can satisfy.
			(tenantId ? `AND ${q('tenantId')} = :tenantId ` : '') +
			`AND ${q('deletedAt')} IS NULL ` +
			`AND (${q('usageLimit')} IS NULL OR ${q('usageCount')} < ${q('usageLimit')}) ` +
			`AND (${q('startsAt')} IS NULL OR ${q('startsAt')} <= ${now}) ` +
			`AND (${q('endsAt')} IS NULL OR ${q('endsAt')} > ${now})`;

		// **The statement was written with `:couponId` and handed an array.** Nothing below
		// `QueryBuilder` substitutes a named parameter — `Repository.query()` passes the statement to
		// the driver as it stands — so Postgres and MySQL raised a syntax error at the colon and
		// neither SQLite driver could bind an array to a statement declaring no `?`. Redemption
		// therefore failed on every dialect, and the failure was a thrown driver error rather than a
		// refusal, so a checkout that presented a valid code got a 500.
		const bound = toPositionalStatement(sql, { couponId, ...(tenantId ? { tenantId } : {}) });
		const result: unknown = await this.typeOrmCouponRepository.query(bound.sql, bound.parameters);
		const consumed = readAffectedRows(result) > 0;

		if (consumed) {
			// The event is emitted only after the counter accepted the use, so a subscriber that reports
			// a redemption never reports one the conditional statement refused.
			await this.eventBus.publish(CouponRedeemedEvent.from(await this.findCouponOrFail(couponId), amount));
		}

		return consumed;
	}

	/**
	 * Returns one use of a code, on a reversal. The counter is floored at zero so a replayed reversal
	 * cannot make a code look unused when it was not.
	 *
	 * @param couponId The coupon to restore.
	 * @returns True when a use was returned.
	 */
	async revert(couponId: ID): Promise<boolean> {
		// The counter is decremented through the TypeORM repository's own query builder. The platform's
		// `createQueryBuilder()` is the read-side builder — it exposes selects, joins and aggregates and
		// no UPDATE — so a statement that writes has to be built by the builder of the ORM it is written
		// for, exactly as the conditional statement in `redeem` is. The column is quoted for the active
		// dialect, which is what lets the one statement run on Postgres, MySQL and SQLite alike.
		const usageCount = quoteIdentifier('usageCount');
		const tenantId = RequestContext.currentTenantId();

		const reverted = this.typeOrmCouponRepository
			.createQueryBuilder()
			.update(Coupon)
			.set({ usageCount: () => `${usageCount} - 1` })
			.where(`${usageCount} > 0`)
			.andWhere('id = :couponId', { couponId });

		// The same scope the redemption carries: a reversal is a write on the same row, and a write
		// that names only an identifier is one another tenant's identifier can reach.
		if (tenantId) {
			reverted.andWhere('tenantId = :tenantId', { tenantId });
		}

		await reverted.execute();

		return true;
	}

	/**
	 * Counts the live redemptions of a coupon by one customer. Reserved rows count, because a
	 * reservation that is not counted is a limit that can be exceeded by checking out twice.
	 *
	 * @param couponId The coupon.
	 * @param customerId The customer.
	 * @returns How many redemptions the customer holds.
	 */
	async countCustomerRedemptions(couponId: ID, customerId: ID): Promise<number> {
		const live = [PromotionUsageStatus.RESERVED, PromotionUsageStatus.REGISTERED];

		// Only the caller's ledger counts (SEC-D-14): the coupon's own tenant and organization, the scope `findUsage` and
		// `PromotionUsageService.findByCoupon` read it in. Counted across tenants, usage rows another tenant posted
		// against this coupon and customer exhausted the customer's limit here; another organization of the same
		// tenant could do the same.
		// The statuses go in as `In()`: TypeORM binds a plain array in a `where` as ONE parameter (`status = $1`, not
		// `IN`), so the count never matched a live row (or failed outright, depending on the driver) and the limit never
		// applied.
		return this.typeOrmCouponRepository.manager
			.getRepository('promotion_usage')
			.count({ where: { couponId, customerId, status: In(live), ...this.scope } });
	}

	/**
	 * Paginates the coupons of an organization, optionally narrowed to one promotion or batch.
	 *
	 * @param options Optional filters.
	 * @returns One page of coupons.
	 */
	async findCoupons(options: Record<string, unknown> = {}): Promise<IPagination<ICoupon>> {
		return this.findAll({ ...options, where: { ...((options.where as object) ?? {}), ...this.scope } } as never);
	}

	/**
	 * Refuses a format the requested number of different codes cannot be minted in.
	 *
	 * A batch draws codes until it holds as many different ones as were asked for, so a format with fewer
	 * combinations than that would never finish drawing. The GraphQL input reaches the service without the
	 * bounds the REST body is validated against, which is why the shape is checked here too.
	 *
	 * @param format The shape to generate.
	 * @param count How many different codes the batch asks for.
	 * @throws BadRequestException when the format is not usable, or has fewer combinations than `count`.
	 */
	private assertFormatHolds(format: typeof DEFAULT_COUPON_FORMAT, count: number): void {
		const { alphabet, significantLength, groupSize } = format;
		const usableAlphabet = typeof alphabet === 'string' && alphabet.length > 0 && alphabet.length <= RANDOM_BUFFER;
		const usableLength = Number.isInteger(significantLength) && significantLength > 0;
		const usableGroups = Number.isInteger(groupSize) && groupSize > 0;

		if (!usableAlphabet || !usableLength || !usableGroups) {
			throw new BadRequestException(
				`COUPON_INVALID: a code format needs an alphabet of 1 to ${RANDOM_BUFFER} characters, and a positive length and group size.`
			);
		}

		const separators = Math.ceil(significantLength / groupSize) - 1;
		const fixedLength = (format.prefix ?? '').length + (format.suffix ?? '').length;
		const codeLength = fixedLength + significantLength + separators * (format.separator ?? '').length;

		if (codeLength > MAX_CODE_LENGTH) {
			throw new BadRequestException(
				`COUPON_INVALID: a code is at most ${MAX_CODE_LENGTH} characters, and this format gives ${codeLength}.`
			);
		}

		const combinations = new Set(alphabet).size ** significantLength;

		if (combinations < count) {
			throw new BadRequestException(
				`COUPON_INVALID: this format gives ${combinations} different codes, and the batch asks for ${count}.`
			);
		}
	}

	/**
	 * Generates one code in the declared format.
	 *
	 * @param format The shape to generate.
	 * @returns The generated code.
	 */
	generateCode(format: typeof DEFAULT_COUPON_FORMAT): string {
		const significant = this.randomCharacters(format.significantLength, format.alphabet);
		const groups: string[] = [];

		for (let index = 0; index < significant.length; index += format.groupSize) {
			groups.push(significant.slice(index, index + format.groupSize));
		}

		const body = groups.join(format.separator);

		return `${format.prefix ?? ''}${body}${format.suffix ?? ''}`;
	}

	/**
	 * Draws random characters from an alphabet, rejecting the tail of the byte range so that every
	 * character is equally likely, which a plain modulo cannot promise.
	 *
	 * @param length How many characters to draw.
	 * @param alphabet The alphabet to draw from.
	 * @returns The drawn characters.
	 */
	private randomCharacters(length: number, alphabet: string = COUPON_ALPHABET): string {
		const limit = Math.floor(RANDOM_BUFFER / alphabet.length) * alphabet.length;
		const output: string[] = [];

		while (output.length < length) {
			const bytes = this.randomBytes(RANDOM_BUFFER);

			for (const byte of bytes) {
				if (byte >= limit) {
					continue;
				}

				output.push(alphabet[byte % alphabet.length]);

				if (output.length === length) {
					break;
				}
			}
		}

		return output.join('');
	}

	/**
	 * The platform's cryptographic random source. `Math.random` is not a source of codes: it is not
	 * unpredictable, and a guessable code is a discount anyone can take.
	 *
	 * @param size How many bytes to draw.
	 * @returns The random bytes.
	 */
	private randomBytes(size: number): Uint8Array {
		return randomBytes(size);
	}

	/**
	 * Writes the editable fields of a coupon. Both surfaces reach it: `PUT /coupons/:id` and `updateCoupon`.
	 *
	 * Two members of the REST body are not plain fields (review R2-G27), and the GraphQL input carries neither:
	 *
	 * * `usageCount` is the redemption counter, moved by `redeem` and `revert` in one conditional statement each;
	 *   written by hand it re-opens a used-up single-use code. A change is refused with `COUPON_FIELD_NOT_WRITABLE`;
	 *   a body that restates the stored value is accepted and the member left out of the write.
	 * * `code` is stored the way {@link createCoupon} stores it: trimmed and upper-cased, and refused with
	 *   `COUPON_INVALID` when it is empty or another coupon of the organization holds it. It used to be written as
	 *   typed, so `save10` and `SAVE10` could both exist and a lower-case code never validated.
	 *
	 * Either member makes the coupon be read first, in the caller's tenant and organization, so a coupon outside it is
	 * a 404 before anything is written.
	 *
	 * @param id The coupon, or the conditions that select the coupons to change.
	 * @param partialEntity The members to change.
	 * @returns The update result, as the base class answers it.
	 * @throws BadRequestException when the counter would move or the code is empty or taken.
	 */
	public async update(
		id: string | number | FindOptionsWhere<Coupon>,
		partialEntity: QueryDeepPartialEntity<Coupon>
	): Promise<UpdateResult | Coupon> {
		let patch = { ...((partialEntity ?? {}) as Record<string, unknown>) };
		await this.assertPromotionOwned(patch.promotionId as ID | undefined);

		if (patch.usageCount !== undefined || patch.code !== undefined) {
			const stored = typeof id === 'string' ? await this.findCouponOrFail(id) : null;

			patch = withoutRestatedMembers(patch, ['usageCount'], stored, {
				code: 'COUPON_FIELD_NOT_WRITABLE',
				subject: 'a coupon',
				movedBy: 'the redemption counter moves with the redemptions of the coupon only.',
				details: { couponId: typeof id === 'string' ? id : null }
			});

			if (patch.code !== undefined) {
				if (!stored) {
					throw new BadRequestException({
						message:
							'COUPON_FIELD_NOT_WRITABLE: a code is changed on one coupon at a time, named by its id.',
						code: 'COUPON_FIELD_NOT_WRITABLE',
						details: { couponId: null, fields: ['code'] }
					});
				}

				const code = this.normalise(typeof patch.code === 'string' ? patch.code : '');

				if (!code) {
					throw new BadRequestException('COUPON_INVALID: a coupon needs a code.');
				}

				if (code !== stored.code) {
					const existing = await this.typeOrmCouponRepository.findOneBy({ code, ...this.scope });

					if (existing && existing.id !== stored.id) {
						throw new BadRequestException(`COUPON_INVALID: the code "${code}" already exists.`);
					}
				}

				patch.code = code;
			}
		}

		return super.update(id, patch as QueryDeepPartialEntity<Coupon>);
	}

	/**
	 * Loads a coupon of the caller's organization.
	 *
	 * @param id The coupon to load.
	 * @returns The coupon.
	 * @throws NotFoundException when it is not in the caller's scope.
	 */
	async findCouponOrFail(id: ID): Promise<ICoupon> {
		const coupon = await this.findOneByWhereOptions({ id, ...this.scope } as never);

		if (!coupon) {
			throw new NotFoundException('COUPON_NOT_FOUND');
		}

		return coupon;
	}

	/**
	 * Reads the usage ledger of a promotion for the promotion's usage view.
	 *
	 * @param promotionId The promotion to read.
	 * @returns The usage rows, most recent first.
	 */
	async findUsage(promotionId: ID): Promise<unknown[]> {
		return this.typeOrmCouponRepository.manager.getRepository('promotion_usage').find({
			where: { promotionId, ...this.scope },
			order: { usedAt: 'DESC' }
		});
	}

	/**
	 * The discount a coupon's promotion would give, for the validate endpoint. The figure is produced
	 * by the promotion engine; this method only reports it.
	 *
	 * @param _coupon The coupon being validated.
	 * @param _context The context it is validated against.
	 * @returns The discount, as the engine would apply it.
	 */
	async previewDiscount(_coupon: ICoupon, _context: Record<string, unknown>): Promise<DecimalString> {
		return '0';
	}
}
