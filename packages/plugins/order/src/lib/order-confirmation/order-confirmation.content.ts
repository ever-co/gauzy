import { LanguagesEnum, RoundingMode } from '@gauzy/contracts';
import {
	addDecimalStrings,
	compareDecimalStrings,
	normalizeDecimalString,
	parseDecimalString,
	pow10,
	roundingStrategies
} from '@gauzy/core';
import type { IOrderConfirmationEmail, IOrderConfirmationEmailLine } from '@gauzy/core';
import { OrderLineKind } from '../order.types';
import type { IOrderLineFigures, IOrderTotalsBreakdown } from '../order-totals/order-totals.service';

/** What the confirmation email says about one order: everything but where it goes and in which language. */
export type IOrderConfirmationContent = Omit<
	IOrderConfirmationEmail,
	'languageCode' | 'email' | 'organizationId' | 'tenantId'
>;

/** The order columns the confirmation reads. */
export interface IOrderConfirmationOrder {
	number: string;
	placedAt?: Date | null;
	currency: string;
	currencyDecimals: number;
}

/** The names an order's billing address carries, as the order froze it. */
export interface IOrderConfirmationAddressee {
	contactName?: string | null;
	firstName?: string | null;
	lastName?: string | null;
	company?: string | null;
}

/** How many decimals a quantity is written with at most: the precision the order line stores. */
const QUANTITY_DECIMALS = 6;

const LANGUAGES: readonly string[] = Object.values(LanguagesEnum);

/**
 * The language an order's confirmation is written in: the buyer's locale at placement when the platform writes emails
 * in it (`fr-FR` reads as `fr`), otherwise the fallback, otherwise English.
 *
 * @param locale The order's locale.
 * @param fallback The language of the user who sends it again, when one does.
 */
export function confirmationLanguageOf(locale?: string | null, fallback?: string | null): LanguagesEnum {
	const candidates = [languagePartOf(locale), languagePartOf(fallback)];
	const known = candidates.find((candidate) => LANGUAGES.includes(candidate));
	if (!known) {
		return LanguagesEnum.ENGLISH;
	}
	return known as LanguagesEnum;
}

/** The language part of a locale (`pt` of `pt_BR`), lower-cased; empty when there is none. */
function languagePartOf(locale?: string | null): string {
	const [language] = String(locale ?? '').split(/[-_]/);
	return language.trim().toLowerCase();
}

/**
 * An amount as the language writes it, with the currency's own number of decimals.
 *
 * @param value The exact decimal text the order computed.
 * @param decimals The currency's decimals, as the order froze them.
 * @param language The email's language.
 */
export function formatOrderAmount(value: string, decimals: number, language: string): string {
	const rounded = roundedForDisplay(value, decimals);
	return formatDecimalText(rounded, language);
}

/**
 * A quantity as the language writes it, without trailing zeros.
 *
 * @param value The exact decimal text the order line holds.
 * @param language The email's language.
 */
export function formatOrderQuantity(value: string, language: string): string {
	const rounded = roundedForDisplay(value, QUANTITY_DECIMALS);
	return formatDecimalText(normalizeDecimalString(rounded), language);
}

/** A decimal at a number of decimals, rounded half away from zero as the platform shows every amount. */
function roundedForDisplay(value: string, decimals: number): string {
	return roundingStrategies.active.round(value, decimals, RoundingMode.HALF_UP);
}

/**
 * Decimal text as the language writes it, digit for digit; as the plain text in a language the runtime cannot format
 * in. The text is never read as a binary number, which holds no exact cent above about 70 trillion.
 */
function formatDecimalText(value: string, language: string): string {
	try {
		return localizedDecimalText(value, language);
	} catch {
		return value;
	}
}

/** The integer part grouped as the language groups it, then its decimal separator and the fraction, then the sign. */
function localizedDecimalText(value: string, language: string): string {
	const { units, scale } = parseDecimalString(value);
	const isNegative = units < 0n;
	const magnitude = absoluteUnits(units);
	const unit = pow10(scale);
	const integerText = new Intl.NumberFormat(language).format(magnitude / unit);
	const digitsText = withFractionDigits(integerText, magnitude % unit, scale, language);
	return withSignOf(digitsText, isNegative, language);
}

function absoluteUnits(units: bigint): bigint {
	if (units < 0n) {
		return -units;
	}
	return units;
}

/** The integer text followed by the language's decimal separator and the fraction's digits, leading zeros kept. */
function withFractionDigits(integerText: string, fraction: bigint, scale: number, language: string): string {
	if (scale === 0) {
		return integerText;
	}
	const fractionFormat = new Intl.NumberFormat(language, { minimumIntegerDigits: scale, useGrouping: false });
	return `${integerText}${decimalSeparatorOf(language)}${fractionFormat.format(fraction)}`;
}

function decimalSeparatorOf(language: string): string {
	const parts = new Intl.NumberFormat(language, { minimumFractionDigits: 1 }).formatToParts(0.5);
	const separator = parts.find((part) => part.type === 'decimal');
	return separator?.value ?? '.';
}

/** The digits where the language puts a number of that sign, with its minus sign and direction marks. */
function withSignOf(digitsText: string, isNegative: boolean, language: string): string {
	const parts = new Intl.NumberFormat(language).formatToParts(signSampleOf(isNegative));
	const texts = parts.map((part) => part.value);
	const integerIndex = parts.findIndex((part) => part.type === 'integer');
	texts[integerIndex] = digitsText;
	return texts.join('');
}

function signSampleOf(isNegative: boolean): number {
	if (isNegative) {
		return -1;
	}
	return 1;
}

/**
 * Who the confirmation greets: the contact named on the billing address, else its first and last name, else its
 * company. Null when the order has no billing address or the address names nobody.
 *
 * @param addressee The order's billing address.
 */
export function customerNameOf(addressee?: IOrderConfirmationAddressee | null): string | null {
	const fullName = [addressee?.firstName, addressee?.lastName].filter(Boolean).join(' ');
	const names = [addressee?.contactName, fullName, addressee?.company];
	const named = names.map((name) => String(name ?? '').trim()).find((name) => name.length > 0);
	return named ?? null;
}

/** Whether a line of the breakdown is one the buyer bought: an item with a quantity, never a heading or a note. */
function isBoughtLine(part: IOrderLineFigures): boolean {
	const isItem = (part.line.kind ?? OrderLineKind.ITEM) === OrderLineKind.ITEM;
	const hasQuantity = compareDecimalStrings(part.quantity, '0') > 0;
	return isItem && hasQuantity;
}

/** An amount the email shows only when the order has one: null for zero. */
function shownWhenAny(value: string, decimals: number, language: string): string | null {
	if (compareDecimalStrings(value, '0') === 0) {
		return null;
	}
	return formatOrderAmount(value, decimals, language);
}

/**
 * What the confirmation email says about an order, from the order's totals breakdown: each line bought with its
 * quantity and its amount before discount and tax, then the totals, the item tax and the delivery tax together, as
 * the invoice the order issues states them.
 *
 * @param order The order.
 * @param breakdown The order's totals and the figures of each of its lines.
 * @param language The email's language.
 * @param customerName Who the email greets.
 */
export function orderConfirmationContent(
	order: IOrderConfirmationOrder,
	breakdown: Pick<IOrderTotalsBreakdown, 'lines' | 'exactTotals'>,
	language: string,
	customerName?: string | null
): IOrderConfirmationContent {
	const decimals = order.currencyDecimals;
	const totals = breakdown.exactTotals;
	const lines: IOrderConfirmationEmailLine[] = breakdown.lines.filter(isBoughtLine).map((part) => ({
		title: part.line.title,
		quantity: formatOrderQuantity(part.quantity, language),
		amount: formatOrderAmount(part.subtotal, decimals, language)
	}));
	const tax = addDecimalStrings(totals.taxTotal, totals.shippingTaxTotal);

	return {
		orderNumber: order.number,
		placedAt: order.placedAt ?? null,
		customerName: customerName ?? null,
		currency: order.currency,
		lines,
		subtotal: formatOrderAmount(totals.itemSubtotal, decimals, language),
		discount: shownWhenAny(totals.discountTotal, decimals, language),
		shipping: shownWhenAny(totals.shippingSubtotal, decimals, language),
		tax: formatOrderAmount(tax, decimals, language),
		total: formatOrderAmount(totals.grandTotal, decimals, language)
	};
}
