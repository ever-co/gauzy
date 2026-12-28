import { FactoryProvider, Type } from '@nestjs/common';
import { IRecordTimelineSource } from '@gauzy/contracts';
import { assertDistinctNames, boundImplementations, MultiPortBinding, provideMultiPort } from '../core/multi-port';

/**
 * The sources of the timeline of records. A package that holds part of a record's history (comments, the activity
 * log, runs, emails, calls, files) binds its source to this token, and the timeline reads every bound source. With
 * nothing bound, a timeline has no entries and nothing else changes.
 */
export const RECORD_TIMELINE_SOURCES = Symbol('RECORD_TIMELINE_SOURCES');

/** What is bound to {@link RECORD_TIMELINE_SOURCES}: one source, or a list of them. */
export type RecordTimelineSources = MultiPortBinding<IRecordTimelineSource>;

/**
 * @param bound What is bound to {@link RECORD_TIMELINE_SOURCES}, if anything.
 * @returns The bound sources, in order; none when nothing is bound.
 * @throws Error when two sources share a key: the ids of their entries would collide.
 */
export function recordTimelineSourcesOf(bound: RecordTimelineSources | null | undefined): IRecordTimelineSource[] {
	const sources = boundImplementations(bound);
	assertDistinctNames(
		sources,
		(source) => source.key,
		(key) => `Two record timeline sources share the key "${key}".`
	);
	return sources;
}

/**
 * Binds the sources of several packages to {@link RECORD_TIMELINE_SOURCES} at once, where an installation joins the
 * packages it runs (`apps/api/src/plugin-composition.ts`); each class is a provider of its own package. Two sources
 * with one key stop the boot.
 */
export function provideRecordTimelineSources(
	sources: Type<IRecordTimelineSource>[]
): FactoryProvider<IRecordTimelineSource[]> {
	return provideMultiPort(RECORD_TIMELINE_SOURCES, sources, recordTimelineSourcesOf);
}
