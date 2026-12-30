// cspell:ignore EFGH JKMN
import { BadRequestException, HttpStatus, RequestMethod, Type, ValidationPipe } from '@nestjs/common';
import {
	GUARDS_METADATA,
	HTTP_CODE_METADATA,
	METHOD_METADATA,
	PATH_METADATA,
	PIPES_METADATA
} from '@nestjs/common/constants';
import { instanceToPlain } from 'class-transformer';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { DEFAULT_COUPON_FORMAT } from '../coupon/coupon.service';
import { PromotionPermission } from '../promotion.permissions';
import { GiftCardBalanceDTO } from './dto';
import { GiftCardController } from './gift-card.controller';
import { GiftCard } from './gift-card.entity';

/**
 * R2-G30: `POST /gift-cards` without a `code` failed on the column's NOT NULL, while `issueGiftCard` minted one. The
 * route now mints it with the same generator and format, and hands a stated code through untouched.
 */
describe('GiftCardController.create — a card issued without a code is given one (R2-G30)', () => {
	function controllerUnderTest() {
		const issued: Array<Record<string, unknown>> = [];
		const giftCardService = {
			issue: jest.fn(async (input: Record<string, unknown>) => {
				issued.push(input);

				return { id: 'gc-1', ...input };
			})
		};
		const couponService = { generateCode: jest.fn(() => 'ABCD-EFGH-JKMN') };

		return {
			issued,
			couponService,
			controller: new GiftCardController(giftCardService as never, couponService as never)
		};
	}

	it.each([undefined, '', '   '])('mints a code when the body states %p', async (code) => {
		const { controller, issued, couponService } = controllerUnderTest();

		await controller.create({ initialAmount: '25', currency: 'USD', code, pin: '1234' } as never);

		expect(couponService.generateCode).toHaveBeenCalledWith(DEFAULT_COUPON_FORMAT);
		expect(issued[0]).toMatchObject({ code: 'ABCD-EFGH-JKMN', initialAmount: '25', currency: 'USD', pin: '1234' });
	});

	it('keeps the code the body states', async () => {
		const { controller, issued, couponService } = controllerUnderTest();

		await controller.create({ initialAmount: '25', currency: 'USD', code: 'GC-OWN' } as never);

		expect(couponService.generateCode).not.toHaveBeenCalled();
		expect(issued[0]).toMatchObject({ code: 'GC-OWN' });
	});

	it('answers the issued card without the stored form of its PIN', () => {
		const card = Object.assign(new GiftCard(), { id: 'gc-1', code: 'GC-OWN', pin: 'stored-pin-digest' });

		const answer = instanceToPlain(card);

		expect(answer).toMatchObject({ id: 'gc-1', code: 'GC-OWN' });
		expect(answer).not.toHaveProperty('pin');
	});
});

/**
 * `GET /gift-cards/balance` takes the code and the PIN as query parameters, so a redeemable code and its second
 * factor travel in the URL. `POST /gift-cards/balance` takes them in a validated body instead, and reaches the same
 * lookup under the same grant; the class states the guards and the feature flag for both. The GET is unchanged.
 */
describe('GiftCardController.balanceFromBody — POST /gift-cards/balance reads the code and the PIN from the body', () => {
	const BALANCE = { balance: '25.000000', currency: 'USD', status: 'ACTIVE' };

	const post = GiftCardController.prototype.balanceFromBody;
	const get = GiftCardController.prototype.balance;

	function controllerUnderTest() {
		const giftCardService = { balanceByCode: jest.fn(async () => BALANCE) };

		return { giftCardService, controller: new GiftCardController(giftCardService as never) };
	}

	/** The route handlers of a controller and of its parents. */
	function handlersOf(target: Type<unknown>): Array<(...args: unknown[]) => unknown> {
		const handlers: Array<(...args: unknown[]) => unknown> = [];
		for (let prototype = target.prototype; prototype && prototype !== Object.prototype;) {
			for (const name of Object.getOwnPropertyNames(prototype)) {
				const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
				if (typeof handler === 'function' && Reflect.getMetadata(PATH_METADATA, handler) !== undefined) {
					handlers.push(handler);
				}
			}
			prototype = Object.getPrototypeOf(prototype);
		}
		return handlers;
	}

	/** The body as the route's own validation pipe hands it to the handler, or what the pipe throws. */
	function validated(body: unknown): Promise<unknown> {
		const pipes: unknown[] = Reflect.getMetadata(PIPES_METADATA, post) ?? [];
		const pipe = pipes.find((candidate): candidate is ValidationPipe => candidate instanceof ValidationPipe);
		if (!pipe) {
			throw new Error('POST /gift-cards/balance states no validation pipe');
		}
		return pipe.transform(body, { type: 'body', metatype: GiftCardBalanceDTO, data: undefined });
	}

	it('is a POST on balance answering 200, under the grant and the guards the GET states', () => {
		expect(Reflect.getMetadata(METHOD_METADATA, post)).toBe(RequestMethod.POST);
		expect(Reflect.getMetadata(PATH_METADATA, post)).toBe('balance');
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, post)).toBe(HttpStatus.OK);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, post)).toEqual([PromotionPermission.GIFT_CARDS_VIEW]);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, post)).toEqual(Reflect.getMetadata(PERMISSIONS_METADATA, get));
		expect(Reflect.getMetadata(GUARDS_METADATA, post)).toEqual(Reflect.getMetadata(GUARDS_METADATA, get));
	});

	it('leaves the GET as it was', () => {
		expect(Reflect.getMetadata(METHOD_METADATA, get)).toBe(RequestMethod.GET);
		expect(Reflect.getMetadata(PATH_METADATA, get)).toBe('balance');
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, get)).toEqual([PromotionPermission.GIFT_CARDS_VIEW]);
	});

	it('is the only POST route a request for /gift-cards/balance can reach', () => {
		const postPaths = handlersOf(GiftCardController)
			.filter((handler) => Reflect.getMetadata(METHOD_METADATA, handler) === RequestMethod.POST)
			.map((handler) => Reflect.getMetadata(PATH_METADATA, handler) as string);

		expect(postPaths.filter((path) => path === 'balance' || /^:[^/]+$/.test(path))).toEqual(['balance']);
	});

	it('reads the balance through the lookup the GET uses', async () => {
		const { controller, giftCardService } = controllerUnderTest();

		await expect(controller.balanceFromBody({ code: 'ACME-GIFT-0042', pin: '4821' })).resolves.toEqual(BALANCE);
		expect(giftCardService.balanceByCode).toHaveBeenCalledTimes(1);
		expect(giftCardService.balanceByCode).toHaveBeenCalledWith('ACME-GIFT-0042', '4821');
	});

	it('trims the code, keeps the PIN as sent, and drops what the body does not declare', async () => {
		await expect(
			validated({ code: '  ACME-GIFT-0042 ', pin: ' 4821', tenantId: '00000000-0000-4000-8000-000000000001' })
		).resolves.toEqual({ code: 'ACME-GIFT-0042', pin: ' 4821' });
		await expect(validated({ code: 'ACME-GIFT-0042' })).resolves.toEqual({ code: 'ACME-GIFT-0042' });
	});

	it.each([
		['no code', {}],
		['an empty code', { code: '' }],
		['a blank code', { code: '   ' }],
		['a code that is not a string', { code: 42 }],
		['a code longer than 64 characters', { code: 'G'.repeat(65) }],
		['a PIN that is not a string', { code: 'ACME-GIFT-0042', pin: 4821 }],
		['a PIN longer than 255 characters', { code: 'ACME-GIFT-0042', pin: '9'.repeat(256) }]
	])('refuses a body with %s', async (_case, body) => {
		await expect(validated(body)).rejects.toBeInstanceOf(BadRequestException);
	});
});
