import { NbAuthComponent, NbAuthService } from '@nebular/auth';
import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { Location } from '@angular/common';
import { ActivatedRoute, NavigationStart, Params, Router } from '@angular/router';
import { Observable, map, tap } from 'rxjs';
import { filter } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ngx-auth',
    templateUrl: './auth.component.html',
    styleUrls: ['./auth.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class NgxAuthComponent extends NbAuthComponent implements OnInit {
	public isRegister: boolean = false;
	public isLogin: boolean = false;
	public queryParams$: Observable<Params>; // Observable for the query params

	constructor(
		readonly auth: NbAuthService,
		readonly location: Location,
		private readonly _router: Router,
		private readonly _route: ActivatedRoute
	) {
		super(auth, location);
	}

	ngOnInit() {
		this.updateAuthPageClasses(this._router.url);

		// Create an observable to listen to query parameter changes in the current route.
		this.queryParams$ = this._route.queryParams.pipe(
			// Filter and ensure that query parameters are present.
			filter((params: Params) => !!params),

			// Use 'untilDestroyed' to handle component lifecycle and avoid memory leaks.
			untilDestroyed(this)
		);

		// Listen to router events to update the register class.
		this._router.events
			.pipe(
				filter((event) => event instanceof NavigationStart),
				map((event) => event as NavigationStart),
				tap((event: NavigationStart) => {
					this.updateAuthPageClasses(event.url);
				})
			)
			.subscribe();
	}

	/**
	 * Update the per-page classes based on the current URL.
	 *
	 * @param url
	 */
	updateAuthPageClasses(url: string) {
		// `url` still carries the query string (`/auth/login?returnUrl=...`), so
		// compare against the path alone or the class never lands on a deep link.
		const path = url.split('?')[0];

		this.isRegister = path === '/auth/register';
		this.isLogin = path === '/auth/login';
	}

	/**
	 * Go back to the return URL.
	 */
	goBack() {
		// Access query parameters from the snapshot.
		const returnUrl = appReturnPath(this._route.snapshot.queryParamMap.get('returnUrl'));

		if (returnUrl) {
			// A page of this application, with its query string: navigate within the Angular application.
			this._router.navigateByUrl(returnUrl, { replaceUrl: true });
		} else {
			// Handle the case when returnUrl is not provided, or is not a page of this application.
			console.error('No return URL provided.');
		}
	}
}

/**
 * The page "Back" may return to: a path of this application only.
 *
 * `returnUrl` comes from the link the sign-in page was opened with, so it is followed only when it is a path of this
 * application, inside the router; another site or any other scheme counts as no return URL.
 *
 * @param returnUrl The `returnUrl` query parameter.
 * @returns The path, or `null` when it is missing or not a path of this application (`https://…`, `//host`,
 * `javascript:…`).
 */
export function appReturnPath(returnUrl: string | null | undefined): string | null {
	if (typeof returnUrl !== 'string') {
		return null;
	}
	return returnUrl.startsWith('/') && !returnUrl.startsWith('//') && !returnUrl.startsWith('/\\') ? returnUrl : null;
}
