import { HttpErrorResponse, HttpRequest } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { DebugElement, Provider, Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { CountryService, CurrencyService, Store, ToastrService } from '@gauzy/ui-core/core';
import { API_PREFIX } from '@gauzy/ui-core/common';

/** A route that refuses, as the API does: a status and its reason. */
export class Refusal {
	constructor(
		readonly status: number,
		readonly message = ''
	) {}
}

/** What a route answers, or how it answers a request. `METHOD /path` is the key. */
export type TaxRoutes = Record<string, unknown>;

export interface ITaxCall {
	route: string;
	body: any;
	request: HttpRequest<unknown>;
}

/** The API behind a page: it answers the routes a spec names and keeps every request. */
export class TaxBackend {
	readonly calls: ITaxCall[] = [];

	constructor(
		readonly routes: TaxRoutes,
		private readonly http: HttpTestingController
	) {}

	/** Answers every request, and the ones an answer sets off, until none is left. */
	settle(): void {
		for (let open = this.http.match(() => true); open.length; open = this.http.match(() => true)) {
			for (const pending of open) {
				if (pending.cancelled) continue;
				const { request } = pending;
				const route = `${request.method} ${request.url.replace(API_PREFIX, '')}`;
				if (!(route in this.routes)) throw new Error(`No answer for ${route}`);
				this.calls.push({ route, body: request.body, request });
				const stated = this.routes[route];
				const answer = typeof stated === 'function' ? stated(request.body) : stated;
				if (answer instanceof Refusal) {
					pending.flush(
						{ statusCode: answer.status, message: answer.message },
						{ status: answer.status, statusText: HttpErrorResponse.name }
					);
				} else {
					pending.flush(answer as object);
				}
			}
		}
	}

	/** The writes, in the order they were sent, without the organization every one of them names. */
	writes(): Array<{ route: string; body: any }> {
		return this.calls.filter(({ route }) => !route.startsWith('GET')).map(({ route, body }) => ({ route, body }));
	}
}

/** Who looks at the page, and for which organization. */
export class TaxVisitor {
	readonly organization$ = new BehaviorSubject<unknown>({ id: 'org-1', tenantId: 'tenant-1', currency: 'CAD' });
	permissions: string[] = [];
	features: string[] = ['FEATURE_TAX'];
}

/** A rendered page or form, driven through the `data-test` marks of its template. */
export class TaxHarness<T> {
	readonly toasts: string[] = [];
	fixture!: ComponentFixture<T>;
	backend!: TaxBackend;

	constructor(readonly visitor = new TaxVisitor()) {}

	providers(): Provider[] {
		const { visitor, toasts } = this;
		const places = <R>(rows: R[]) => ({
			find$: new Subject<boolean>(),
			countries$: of(rows),
			currencies$: of(rows)
		});
		return [
			{
				provide: Store,
				useValue: {
					selectedOrganization$: visitor.organization$,
					user: { tenantId: 'tenant-1' },
					hasPermission: (permission: string) => visitor.permissions.includes(permission),
					hasFeatureEnabled: (feature: string) => visitor.features.includes(feature)
				}
			},
			{ provide: ToastrService, useValue: { success: (key: string) => toasts.push(key) } },
			{ provide: CountryService, useValue: places([{ isoCode: 'CA', country: 'Canada' }]) },
			{ provide: CurrencyService, useValue: places([{ isoCode: 'CAD', currency: 'Canadian dollar' }]) }
		];
	}

	render(component: Type<T>, routes: TaxRoutes = {}, inputs: Record<string, unknown> = {}): this {
		TestBed.configureTestingModule({ imports: [component], providers: this.providers() });
		this.backend = new TaxBackend(routes, TestBed.inject(HttpTestingController));
		this.fixture = TestBed.createComponent(component);
		for (const [name, value] of Object.entries(inputs)) this.fixture.componentRef.setInput(name, value);
		return this.settle();
	}

	settle(): this {
		this.fixture.detectChanges();
		this.backend.settle();
		this.fixture.detectChanges();
		return this;
	}

	/** The element carrying a mark; a path (`row-1 open`) looks inside another one. */
	element(path: string): DebugElement | null {
		const selector = path
			.split(' ')
			.map((mark) => `[data-test="${mark}"]`)
			.join(' ');
		return this.fixture.debugElement.query(By.css(selector));
	}

	has(path: string): boolean {
		return !!this.element(path);
	}

	text(path: string): string {
		return (this.required(path).nativeElement.textContent as string).replace(/\s+/g, ' ').trim();
	}

	click(path: string): this {
		this.required(path).nativeElement.click();
		return this.settle();
	}

	/** Types into an input, as text. */
	type(path: string, value: string): this {
		const input = this.required(path).nativeElement as HTMLInputElement;
		input.value = value;
		input.dispatchEvent(new Event('input'));
		return this.settle();
	}

	choose(path: string, value: unknown): this {
		this.required(path).triggerEventHandler('choose', value);
		return this.settle();
	}

	tick(path: string, checked = true): this {
		this.required(path).triggerEventHandler('checkedChange', checked);
		return this.settle();
	}

	submit(path = 'editor'): this {
		this.required(path).nativeElement.dispatchEvent(new Event('submit', { cancelable: true }));
		return this.settle();
	}

	private required(path: string): DebugElement {
		const element = this.element(path);
		if (!element) throw new Error(`Nothing on the page is marked "${path}"`);
		return element;
	}
}
