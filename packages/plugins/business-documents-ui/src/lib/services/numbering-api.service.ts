import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { IChannel, ID, IPagination, ISequence } from '@gauzy/contracts';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { SeriesChanges } from '../numbering.helpers';

const SEQUENCES = `${API_PREFIX}/sequences`;

/** The most channels the API answers on one page. */
const CHANNELS_PAGE = 100;

function seriesUrl(seriesId: ID, action?: 'advance' | 'reset'): string {
	const url = `${SEQUENCES}/${encodeURIComponent(seriesId)}`;
	return action ? `${url}/${action}` : url;
}

/**
 * The number series routes of the API (`/api/sequences`): reads need `SEQUENCES_VIEW`, writes `SEQUENCES_EDIT`.
 *
 * No call names an organization, because these routes take none: the API works in the organization of the access token.
 * That is not always the one selected in the app (an administrator's token may name none, and then the list holds the
 * series of every organization of the tenant), so a caller keeps the series of the organization it shows, by their
 * `organizationId`. The API refuses a write whose body states a member it does not know.
 */
@Injectable({ providedIn: 'root' })
export class NumberingApiService {
	private readonly http = inject(HttpClient);

	/** Every number series the access token reaches, by key. */
	list(): Observable<ISequence[]> {
		return this.http.get<IPagination<ISequence>>(SEQUENCES).pipe(map(({ items }) => items));
	}

	/** One series, as stored now. */
	find(seriesId: ID): Observable<ISequence> {
		return this.http.get<ISequence>(seriesUrl(seriesId));
	}

	/** Edits a series: only the members stated change. The counter is not one of them. */
	update(seriesId: ID, changes: SeriesChanges): Observable<ISequence> {
		return this.http.put<ISequence>(seriesUrl(seriesId), changes);
	}

	/** Moves the counter forward: the next document is numbered with `nextValue`. */
	advance(seriesId: ID, nextValue: number): Observable<ISequence> {
		return this.http.post<ISequence>(seriesUrl(seriesId, 'advance'), { nextValue });
	}

	/** Restarts the counter, where the series' own setting says a restart is due. */
	restart(seriesId: ID): Observable<ISequence> {
		return this.http.post<ISequence>(seriesUrl(seriesId, 'reset'), {});
	}

	/** The sales channels by id, to name the channel a series belongs to (`CHANNELS_VIEW`). */
	channelNames(): Observable<ReadonlyMap<ID, string>> {
		return this.http
			.get<IPagination<IChannel>>(`${API_PREFIX}/channels`, { params: { take: CHANNELS_PAGE } })
			.pipe(map(({ items }) => new Map(items.map((channel) => [channel.id as ID, channel.name]))));
	}
}
