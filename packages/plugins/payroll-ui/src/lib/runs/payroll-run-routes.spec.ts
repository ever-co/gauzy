import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import {
	PayrollFrequencyEnum,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { PayrollRunStep } from '../payroll-ui.helpers';
import { PayrollRunApiService } from '../services/payroll-run-api.service';
import { payrollLine, payRun } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { RunsListComponent } from './runs-list.component';
import { TypedRunComponent } from './typed-run.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

/**
 * The routes of `PayrollRunController` with the permission each asks for, read from its source: a route these pages
 * need that the API does not have, or no longer has, fails here.
 */
function routesOfTheApi(): Map<string, string> {
	const file = join(__dirname, '../../../../../core/src/lib/payroll-run/payroll-run.controller.ts');
	const source = readFileSync(file, 'utf8');
	const routes = new Map<string, string>();
	/** What the controller asks for where a handler names no permission of its own. */
	let ofAll = '';
	let own = '';
	let route = '';
	for (const line of source.split('\n')) {
		own = /@Permissions\(PermissionsEnum\.(\w+)\)/.exec(line)?.[1] ?? own;
		const [, method, path] = /@(Get|Post|Put|Delete)\('([^']*)'\)/.exec(line) ?? [];
		if (method) {
			route = `${method.toUpperCase()} /payroll-run${path.replace(/\/$/, '')}`;
		}
		if (/^export class /.test(line)) {
			ofAll = own;
			own = '';
		} else if (/^\tasync \w+\(/.test(line)) {
			routes.set(route, own || ofAll);
			own = '';
		}
	}
	return routes;
}

describe('The payroll pages and the /payroll-run routes', () => {
	const { ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT, ORG_PAYROLL_APPROVE } = PermissionsEnum;
	const everything = [ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT, ORG_PAYROLL_APPROVE];
	const routes = routesOfTheApi();

	/** Every request the page has sent since the last call, as the route of the API it goes to. */
	function used(): string[] {
		const requests: TestRequest[] = TestBed.inject(HttpTestingController).match(() => true);
		return requests.map(({ request }) => {
			const route = request.url
				.replace(/^.*(?=\/payroll-run)/, '')
				.replace('run-1', ':id')
				.replace('line-1', ':itemId');
			return `${request.method} ${route}`;
		});
	}

	/** Opens the run in a status and forgets the requests that read it. */
	function openRun(status = PayrollRunStatusEnum.DRAFT) {
		const page = renderPage(TypedRunComponent, { permissions: everything, params: { id: 'run-1' } });
		const read = used();
		page.page.run.set(payRun({ status, items: [payrollLine('line-1')] }));
		page.page.view.set('ready');
		page.fixture.detectChanges();
		/** The request a dialog makes once it is confirmed. */
		const confirm = (input?: unknown) => {
			const { context } = (page.open.mock.lastCall?.[1] as { context: { context: Record<string, unknown> } })
				.context;
			const act = (context['run'] ?? context['save']) as (input?: unknown) => Observable<unknown>;
			act(input).subscribe();
			return used();
		};
		return { ...page, read, confirm };
	}

	it('reads the controller', () => {
		expect(routes.size).toBeGreaterThanOrEqual(13);
		expect(routes.get('GET /payroll-run')).toBe('ORG_PAYROLL_VIEW');
	});

	it('lists the runs and their totals', () => {
		renderPage(RunsListComponent, { permissions: [ORG_PAYROLL_VIEW] });
		const asked = used().sort();
		expect(asked).toEqual(['GET /payroll-run', 'GET /payroll-run/statistics']);
		expect(asked.map((route) => routes.get(route))).toEqual(['ORG_PAYROLL_VIEW', 'ORG_PAYROLL_VIEW']);
	});

	it('reads a run with its summary', () => {
		const { read } = openRun();
		expect(read.sort()).toEqual(['GET /payroll-run/:id', 'GET /payroll-run/:id/summary']);
		expect(read.map((route) => routes.get(route))).toEqual(['ORG_PAYROLL_VIEW', 'ORG_PAYROLL_VIEW']);
	});

	it('writes the details of a new run and of a draft', () => {
		const details = {
			periodStart: '2026-12-01',
			periodEnd: '2026-12-31',
			payDate: '2026-12-30',
			frequency: PayrollFrequencyEnum.MONTHLY,
			currency: 'EUR',
			notes: ''
		};
		const { page } = openRun();
		page.save(details);
		page.busy.set(false);
		page.run.set(null);
		page.save(details);
		const written = used();
		expect(written).toEqual(['PUT /payroll-run/:id', 'POST /payroll-run']);
		expect(written.map((route) => routes.get(route))).toEqual(['ORG_PAYROLL_EDIT', 'ORG_PAYROLL_EDIT']);
	});

	it('adds, changes and removes a line', () => {
		const line = {
			employeeId: 'employee-ada',
			type: PayrollItemTypeEnum.BONUS,
			category: PayrollItemCategoryEnum.EARNING,
			amount: 10
		};
		const { click, confirm } = openRun();
		const written: string[] = [];
		click('add-line');
		written.push(...confirm(line));
		click('edit-line');
		written.push(...confirm(line));
		click('remove-line');
		written.push(...confirm());
		expect(written).toEqual([
			'POST /payroll-run/:id/items',
			'PUT /payroll-run/:id/items/:itemId',
			'DELETE /payroll-run/:id/items/:itemId'
		]);
		expect(new Set(written.map((route) => routes.get(route)))).toEqual(new Set(['ORG_PAYROLL_EDIT']));
	});

	it.each<[PayrollRunStep, PayrollRunStatusEnum, PermissionsEnum]>([
		['submit', PayrollRunStatusEnum.DRAFT, ORG_PAYROLL_EDIT],
		['approve', PayrollRunStatusEnum.PENDING_APPROVAL, ORG_PAYROLL_APPROVE],
		['process', PayrollRunStatusEnum.APPROVED, ORG_PAYROLL_APPROVE],
		['cancel', PayrollRunStatusEnum.DRAFT, ORG_PAYROLL_EDIT]
	])('takes the step %s with one request', (step, status, permission) => {
		const { click, confirm } = openRun(status);
		click(step);
		expect(confirm()).toEqual([`PUT /payroll-run/:id/${step}`]);
		expect(routes.get(`PUT /payroll-run/:id/${step}`)).toBe(permission);
	});

	it('sends every method of the service to a route the API has', () => {
		const api = TestBed.inject(PayrollRunApiService) as unknown as Record<string, (...args: unknown[]) => unknown>;
		const methods = Object.getOwnPropertyNames(PayrollRunApiService.prototype).filter(
			(name) => name !== 'constructor'
		);
		const args: Record<string, unknown[]> = {
			runs: [{}, 1],
			statistics: [],
			createRun: [{}],
			stepRun: ['run-1', 'submit'],
			updateLine: ['run-1', 'line-1', {}],
			removeLine: ['run-1', 'line-1']
		};
		for (const method of methods) {
			(api[method]('org-1', ...(args[method] ?? ['run-1', {}])) as Observable<unknown>).subscribe();
		}
		const asked = used();
		expect(asked).toHaveLength(methods.length);
		expect(asked.filter((route) => !routes.has(route))).toEqual([]);
	});
});
