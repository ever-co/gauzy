import { map, Observable, of, switchMap, tap } from 'rxjs';
import { IPage } from '../models/admin-console.model';

/**
 * A page that knows where it starts. The page on screen is not always the page asked for: the one before it stays
 * while the next is read, and when that fails.
 */
export interface IPageAt<T> extends IPage<T> {
	offset: number;
}

/**
 * One page of a list, or its last page when the list became too short for the offset asked for: its last rows were
 * decided on, here or by somebody else, or cleaned up. An empty page would read as an empty list.
 *
 * @param read Asks the API for the page at an offset.
 * @param offset The page asked for.
 * @param limit The rows of a page.
 * @param moved Told the offset of the last page, once it is read instead.
 */
export function readPageOrLast<T>(
	read: (offset: number) => Observable<IPage<T>>,
	offset: number,
	limit: number,
	moved: (offset: number) => void
): Observable<IPageAt<T>> {
	const readAt = (start: number) => read(start).pipe(map((page) => ({ ...page, offset: start })));
	return readAt(offset).pipe(
		switchMap((page) => {
			if (page.items.length || offset === 0) return of(page);
			const last = Math.max(0, Math.ceil(page.total / limit) - 1) * limit;
			// Nothing is left at all: the answer in hand says so.
			return (page.total > 0 ? readAt(last) : of({ ...page, offset: last })).pipe(tap(() => moved(last)));
		})
	);
}
