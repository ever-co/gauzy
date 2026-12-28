import { FactoryProvider, Type } from '@nestjs/common';
import { IRetentionSource, RETENTION_KEEP } from '@gauzy/contracts';
import { assertDistinctNames, boundImplementations, MultiPortBinding, provideMultiPort } from '../core/multi-port';

/**
 * The kinds of records and logs the installation keeps for a time: the recycle bin, a history, the runs of a report.
 *
 * The package that owns a kind binds its source to this token, with the period the kind is kept by default and how to
 * count and remove what is past it. Declaring a kind removes nothing: a source is only called by what runs the
 * retention of a tenant. A kind whose data exists before its source declares {@link RETENTION_KEEP}, so that data goes
 * only where a tenant asks for it.
 */
export const RETENTION_SOURCES = Symbol('RETENTION_SOURCES');

/** What is bound to {@link RETENTION_SOURCES}: one source, or a list of them. */
export type RetentionSources = MultiPortBinding<IRetentionSource>;

/** The widths of the columns a tenant's policy stores a kind, the date it counts from and a period in. */
const KIND_MAX_LENGTH = 96;
const ANCHOR_MAX_LENGTH = 64;
const PERIOD_MAX_LENGTH = 16;

/** An ISO 8601 period: `P30D`, `P1Y6M`, `PT24H`. */
const ISO_PERIOD = /^P(?=.)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/;

/**
 * Whether a value says how long a kind is kept: {@link RETENTION_KEEP}, or an ISO 8601 period longer than nothing.
 *
 * @param value The value of a `keepFor` or `defaultKeepFor`.
 */
export function isRetentionPeriod(value: unknown): value is string {
	if (value === RETENTION_KEEP) {
		return true;
	}
	if (typeof value !== 'string' || value.length > PERIOD_MAX_LENGTH) {
		return false;
	}
	// A period of zero would put every record past it at once.
	return ISO_PERIOD.test(value) && /[1-9]/.test(value);
}

/** @throws Error when what a source declares could not be stored in a policy, or run. */
function assertDeclared(source: IRetentionSource): void {
	if (!source.kind || source.kind.length > KIND_MAX_LENGTH) {
		throw new Error(`"${source.kind}" is not a retention kind: it has 1 to ${KIND_MAX_LENGTH} characters.`);
	}
	if (!isRetentionPeriod(source.defaultKeepFor)) {
		throw new Error(
			`The retention kind "${source.kind}" is kept for "${source.defaultKeepFor}" by default, which is neither ${RETENTION_KEEP} nor an ISO 8601 period such as P180D.`
		);
	}
	if (!source.anchors?.length || !source.actions?.length) {
		throw new Error(
			`The retention kind "${source.kind}" declares no anchor or no action, so no policy could be set for it.`
		);
	}
	const unusable = source.anchors.find((anchor) => !anchor || anchor.length > ANCHOR_MAX_LENGTH);
	if (unusable !== undefined) {
		throw new Error(
			`The retention kind "${source.kind}" names the anchor "${unusable}": an anchor has 1 to ${ANCHOR_MAX_LENGTH} characters.`
		);
	}
}

/**
 * @param bound What is bound to {@link RETENTION_SOURCES}, if anything.
 * @returns The bound sources, in order; none when nothing is bound.
 * @throws Error when two sources declare one kind (its records would be removed by whichever comes first), or when a
 * declaration is not usable.
 */
export function retentionSourcesOf(bound: RetentionSources | null | undefined): IRetentionSource[] {
	const sources = boundImplementations(bound);
	sources.forEach(assertDeclared);
	assertDistinctNames(
		sources,
		(source) => source.kind,
		(kind) => `Two retention sources declare the kind "${kind}".`
	);
	return sources;
}

/**
 * Binds the sources of several packages to {@link RETENTION_SOURCES} at once, where an installation joins the packages
 * it runs (`apps/api/src/plugin-composition.ts`); each class is a provider of its own package. A declaration that
 * cannot be used stops the boot.
 */
export function provideRetentionSources(sources: Type<IRetentionSource>[]): FactoryProvider<IRetentionSource[]> {
	return provideMultiPort(RETENTION_SOURCES, sources, retentionSourcesOf);
}
