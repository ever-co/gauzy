// cspell:ignore Showable
import { inject, Injectable } from '@angular/core';
import { Observable, of, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { IUser } from '@gauzy/contracts';
import { GAUZY_ENV } from '@gauzy/ui-config';
import { Store } from '@gauzy/ui-core/core';
import { EverConnectUiService } from '../services/ever-connect.service';
import { isEverCloudClient, isLicenceAudience, isShowable, LicenceSummary, roleNameOf } from './licence.logic';

/** The summary with the person it was read for (their dismissals are kept by user id). */
export interface LicenceSummaryFor {
	userId: string;
	summary: LicenceSummary;
}

/**
 * The licence summary of the signed-in person, read once per person (and again on `refresh()`) and
 * shared by the notice and the Licence section. It is `null`, without a request, for anyone who is not
 * an owner or administrator and wherever Ever operates the installation; it is `null` too when the API
 * has no answer (an older API, a tenant that does not run the installation, a failure): then nothing is
 * shown, and nothing else in the app changes.
 */
@Injectable({ providedIn: 'root' })
export class EverConnectLicenceService {
	private readonly store = inject(Store);
	private readonly api = inject(EverConnectUiService);
	private readonly environment = inject(GAUZY_ENV, { optional: true }) as {
		API_BASE_URL?: string;
		CLIENT_BASE_URL?: string;
	} | null;

	/** Whether this web app is one Ever operates (then nothing is asked and nothing is shown). */
	everCloud(): boolean {
		return isEverCloudClient({
			pageHost: typeof window === 'undefined' ? null : window.location?.host,
			apiBaseUrl: this.environment?.API_BASE_URL,
			clientBaseUrl: this.environment?.CLIENT_BASE_URL,
			billingEnabled: this.store.billingEnabled
		});
	}

	/** Sent by `refresh()`: the summary is read again for the person it is shown to. */
	private readonly again$ = new Subject<void>();

	/**
	 * Reads the summary again, after the connection or its licence document changed on screen (the
	 * operator connected, disconnected or imported a document on the Ever Platform page): the Licence
	 * section and the notice then say what the page below them says. The answer on screen stays until
	 * the new one is there. Nothing is asked where nothing is shown: for a regular member, on Ever's
	 * cloud, or while neither the section nor the notice is on screen.
	 */
	refresh(): void {
		this.again$.next();
	}

	readonly summary$: Observable<LicenceSummaryFor | null> = this.store.user$.pipe(
		map((user: IUser | null | undefined) =>
			user?.id && user.tenantId && isLicenceAudience(roleNameOf(user)) ? String(user.id) : null
		),
		distinctUntilChanged(),
		switchMap((userId) =>
			!userId || this.everCloud()
				? of(null)
				: this.again$.pipe(
						startWith(undefined),
						switchMap(() =>
							this.api.licenceSummary().pipe(
								map((summary) => (isShowable(summary) ? { userId, summary } : null)),
								catchError(() => of(null))
							)
						),
						// Another person: nothing of the previous one stays on screen while theirs is read.
						startWith(null)
					)
		),
		shareReplay({ bufferSize: 1, refCount: true })
	);
}
