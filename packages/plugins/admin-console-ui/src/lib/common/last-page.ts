import { Observable, of, switchMap, tap } from 'rxjs';
import { IPage } from '../models/admin-console.model';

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
): Observable<IPage<T>> {
	return read(offset).pipe(
		switchMap((page) => {
			if (page.items.length || offset === 0) return of(page);
			const last = Math.max(0, Math.ceil(page.total / limit) - 1) * limit;
			// Nothing is left at all: the answer in hand says so.
			return (page.total > 0 ? read(last) : of(page)).pipe(tap(() => moved(last)));
		})
	);
}
