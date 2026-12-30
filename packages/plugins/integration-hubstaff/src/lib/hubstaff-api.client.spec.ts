import { Logger } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { Observable, of, throwError } from 'rxjs';
import {
	HUBSTAFF_MAX_PAGES,
	HUBSTAFF_MAX_RETRIES,
	HUBSTAFF_PAGE_LIMIT,
	HUBSTAFF_REQUEST_TIMEOUT_MS,
	HUBSTAFF_RETRY_WAITS_MS,
	HubstaffApiClient,
	withPage
} from './hubstaff-api.client';
import { HubstaffRequestException } from './hubstaff-error';
import { HubstaffRateLimitedException, HubstaffWaitBudget } from './hubstaff-request-pacer';

const TOKEN = 'tok-SECRET-0001';

function failed(status?: number, headers: object = {}): AxiosError {
	const config = { method: 'get', url: 'projects/9/tasks?page_limit=500', headers: new AxiosHeaders({ Authorization: `Bearer ${TOKEN}` }) } as never;
	return new AxiosError(
		status ? `Request failed with status code ${status}` : 'timeout of 60000ms exceeded',
		status ? 'ERR_BAD_RESPONSE' : 'ECONNABORTED',
		config,
		{},
		status ? ({ status, statusText: 'Failed', headers, config, data: {} } as never) : undefined
	);
}

/** A client whose waits are recorded instead of slept, over an HTTP stub that answers `answers` in order. */
function client(answers: Array<() => Observable<unknown>>) {
	const slept: number[] = [];
	const sleep = async (ms: number) => {
		slept.push(ms);
	};
	const get = jest.fn(() => (answers.shift() ?? (() => of({ data: {}, headers: {} })))());
	const api = HubstaffApiClient.withClock({ get } as never, sleep, () => 0);
	return { api, get, slept };
}

const ok = (data: object, headers: object = { 'ratelimit-remaining': '100', 'ratelimit-reset': '100' }) => () =>
	of({ data, headers });

describe('HubstaffApiClient', () => {
	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('limits every request to 60 seconds and sends the connection’s token', async () => {
		const { api, get } = client([ok({ organizations: [] })]);

		await api.get('organizations', TOKEN, 't:a', HubstaffWaitBudget.forSync());

		expect(get).toHaveBeenCalledWith('organizations', {
			headers: { Authorization: `Bearer ${TOKEN}` },
			timeout: HUBSTAFF_REQUEST_TIMEOUT_MS
		});
	});

	it('honours a "too many requests" answer for as long as Hubstaff asks, then calls again', async () => {
		const { api, slept } = client([() => throwError(() => failed(429, { 'Retry-After': '40' })), ok({ projects: [1] })]);

		await expect(api.get('projects', TOKEN, 't:a', HubstaffWaitBudget.forSync())).resolves.toEqual({ projects: [1] });
		expect(slept).toContain(40_000);
	});

	it('waits at most fifteen minutes for one "too many requests" answer', async () => {
		const { api, slept } = client([() => throwError(() => failed(429, { 'Retry-After': '7200' })), ok({})]);

		await api.get('projects', TOKEN, 't:a', HubstaffWaitBudget.forSync());

		expect(Math.max(...slept)).toBe(15 * 60_000);
	});

	it('answers 429 with the rate-limited code when the wait does not fit the page’s twenty seconds', async () => {
		const { api } = client([() => throwError(() => failed(429, { 'Retry-After': '40' }))]);

		await expect(api.get('organizations', TOKEN, 't:a', HubstaffWaitBudget.forPage())).rejects.toBeInstanceOf(
			HubstaffRateLimitedException
		);
	});

	it.each([502, 503, 504, undefined])('tries %s again with growing waits', async (status) => {
		const { api, slept, get } = client([() => throwError(() => failed(status)), () => throwError(() => failed(status)), ok({ tasks: [] })]);

		await expect(api.get('projects/9/tasks', TOKEN, 't:a', HubstaffWaitBudget.forSync())).resolves.toEqual({ tasks: [] });
		expect(get).toHaveBeenCalledTimes(3);
		expect(slept.filter((ms) => HUBSTAFF_RETRY_WAITS_MS.includes(ms) && ms !== 0)).toEqual(HUBSTAFF_RETRY_WAITS_MS.slice(0, 2));
	});

	it('gives up after five more tries, naming the call only', async () => {
		const answers = Array.from({ length: HUBSTAFF_MAX_RETRIES + 1 }, () => () => throwError(() => failed(503)));
		const { api, get } = client(answers);

		const thrown = (await api
			.get('projects/9/tasks', TOKEN, 't:a', HubstaffWaitBudget.forSync())
			.catch((error) => error)) as HubstaffRequestException;

		expect(get).toHaveBeenCalledTimes(HUBSTAFF_MAX_RETRIES + 1);
		expect(thrown).toBeInstanceOf(HubstaffRequestException);
		expect(JSON.stringify(thrown.getResponse())).not.toContain(TOKEN);
	});

	it('does not try a refused request again', async () => {
		const { api, get } = client([() => throwError(() => failed(401))]);

		await expect(api.get('organizations', TOKEN, 't:a', HubstaffWaitBudget.forSync())).rejects.toMatchObject({ status: 401 });
		expect(get).toHaveBeenCalledTimes(1);
	});

	describe('pages', () => {
		async function collect(api: HubstaffApiClient, onBound?: jest.Mock) {
			const pages: unknown[][] = [];
			for await (const page of api.pages<number>(
				'organizations/7/projects?status=all',
				'projects',
				(path) => api.get(path, TOKEN, 't:a', HubstaffWaitBudget.forSync()),
				onBound
			)) {
				pages.push(page.items);
			}
			return pages;
		}

		it('follows the cursor to the last page, at Hubstaff’s largest page size', async () => {
			const { api, get } = client([
				ok({ projects: [1, 2], pagination: { next_page_start_id: 3 } }),
				ok({ projects: [3, 4], pagination: { next_page_start_id: 5 } }),
				ok({ projects: [5] })
			]);

			await expect(collect(api)).resolves.toEqual([[1, 2], [3, 4], [5]]);
			expect(get.mock.calls.map((call: unknown[]) => call[0])).toEqual([
				`organizations/7/projects?status=all&page_limit=${HUBSTAFF_PAGE_LIMIT}`,
				`organizations/7/projects?status=all&page_limit=${HUBSTAFF_PAGE_LIMIT}&page_start_id=3`,
				`organizations/7/projects?status=all&page_limit=${HUBSTAFF_PAGE_LIMIT}&page_start_id=5`
			]);
		});

		it('stops at the bound and says where', async () => {
			let next = 1;
			const answers = Array.from({ length: HUBSTAFF_MAX_PAGES + 5 }, () => ok({ projects: [next], pagination: { next_page_start_id: ++next } }));
			const { api } = client(answers);
			const onBound = jest.fn();

			const pages = await collect(api, onBound);

			expect(pages).toHaveLength(HUBSTAFF_MAX_PAGES);
			expect(onBound).toHaveBeenCalledWith({ path: 'organizations/7/projects', cursor: HUBSTAFF_MAX_PAGES + 1 });
		});
	});

	describe('withPage', () => {
		it('keeps brackets of time filters and a page size the caller set', () => {
			expect(withPage('projects/1/activities?time_slot[start]=2026-12-01&page_limit=100', 9)).toBe(
				'projects/1/activities?time_slot[start]=2026-12-01&page_limit=100&page_start_id=9'
			);
		});
	});

	it('paces by connection and never by token text', () => {
		expect(HubstaffApiClient.paceKey({ tenantId: 't', integrationId: 'c' }, TOKEN)).toBe('t:c');
		expect(HubstaffApiClient.paceKey(undefined, TOKEN)).not.toContain(TOKEN);
	});
});
