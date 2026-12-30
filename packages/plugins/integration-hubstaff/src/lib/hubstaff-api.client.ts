import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { AxiosResponse, isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { createHash } from 'crypto';
import { describeHubstaffFailure, formatHubstaffFailure, HubstaffRequestException } from './hubstaff-error';
import {
	HUBSTAFF_MAX_RETRY_AFTER_MS,
	HubstaffRequestPacer,
	HubstaffWaitBudget,
	retryAfterMs
} from './hubstaff-request-pacer';

/** The time limit of one request to Hubstaff. */
export const HUBSTAFF_REQUEST_TIMEOUT_MS = 60_000;

/** How many times a request is tried again after a bad gateway, an unavailable service, a timeout or no answer. */
export const HUBSTAFF_MAX_RETRIES = 5;

/** The waits before each new try: from two seconds, growing, to two minutes. */
export const HUBSTAFF_RETRY_WAITS_MS: readonly number[] = [2_000, 6_000, 18_000, 54_000, 120_000];

/** Hubstaff's largest page. */
export const HUBSTAFF_PAGE_LIMIT = 500;

/** The most pages read of one list in one window. */
export const HUBSTAFF_MAX_PAGES = 1_000;

/** Statuses worth another try: Hubstaff or a proxy in front of it was briefly unable to answer. */
const RETRIED_STATUSES = new Set<number>([HttpStatus.BAD_GATEWAY, HttpStatus.SERVICE_UNAVAILABLE, HttpStatus.GATEWAY_TIMEOUT]);

/** One page of a list. */
export interface IHubstaffPage<T> {
	readonly items: T[];
	/** The cursor of the page after this one, when there is one. */
	readonly next?: string | number;
}

/** Where a list stopped when it reached {@link HUBSTAFF_MAX_PAGES}. */
export interface IHubstaffListBound {
	readonly path: string;
	readonly cursor: string | number;
}

/**
 * Reads Hubstaff for one connection: paced per connection, retried on passing failures, each request limited in
 * time, lists followed page by page. A failure leaves as a {@link HubstaffRequestException} that names the call by
 * status, method and path only.
 */
@Injectable()
export class HubstaffApiClient {
	private readonly logger = new Logger(HubstaffApiClient.name);

	/** How the client waits and reads the time; replaced in tests. */
	private sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	private now: () => number = Date.now;

	/** The pace of every connection of this process: the client is one per process. */
	private pacer = new HubstaffRequestPacer((ms) => this.sleep(ms));

	constructor(private readonly _httpService: HttpService) {}

	/**
	 * A client that waits with `sleep` and reads the time from `now`, for tests.
	 *
	 * @param httpService The HTTP client.
	 * @param sleep How to wait.
	 * @param now The clock.
	 */
	static withClock(
		httpService: HttpService,
		sleep: (ms: number) => Promise<void>,
		now: () => number = Date.now
	): HubstaffApiClient {
		const client = new HubstaffApiClient(httpService);
		client.sleep = sleep;
		client.now = now;
		client.pacer = new HubstaffRequestPacer(sleep, now);
		return client;
	}

	/**
	 * The pace key of a connection: its tenant and id; for a bare token, a digest of it (never the token itself).
	 */
	static paceKey(connection: { tenantId?: string; integrationId?: string } | undefined, token: string): string {
		if (connection?.integrationId) {
			return `${connection.tenantId ?? ''}:${connection.integrationId}`;
		}
		return `token:${createHash('sha256').update(token).digest('hex').slice(0, 24)}`;
	}

	/**
	 * One GET in the connection's turn.
	 *
	 * @param path The path, relative to the Hubstaff API.
	 * @param token The bearer token.
	 * @param key The connection's pace key.
	 * @param budget What the caller may still wait.
	 */
	async get<T>(path: string, token: string, key: string, budget: HubstaffWaitBudget): Promise<T> {
		let retries = 0;
		for (;;) {
			try {
				return await this.pacer.inTurn(key, budget, async () => {
					try {
						const response: AxiosResponse<T> = await firstValueFrom(
							this._httpService.get<T>(path, {
								headers: { Authorization: `Bearer ${token}` },
								timeout: HUBSTAFF_REQUEST_TIMEOUT_MS
							})
						);
						return { result: response.data, headers: response.headers };
					} catch (error) {
						// The pause is set before the connection's next request is let go, so that one waits for it too.
						const pause = this.pauseAsked(error);
						if (pause !== undefined) {
							this.pacer.holdUntil(key, this.now() + pause);
						}
						throw error;
					}
				});
			} catch (error) {
				const failure = describeHubstaffFailure(error);
				const pause = this.pauseAsked(error);

				if (pause !== undefined) {
					// The connection's next turn waits until then, and that wait is taken from the budget.
					this.logger.warn(`${formatHubstaffFailure('fetch', failure)}: waiting ${Math.round(pause / 1000)} s`);
					continue;
				}
				const answered = isAxiosError(error) && !!error.response;

				const passing = isAxiosError(error) && (!answered || RETRIED_STATUSES.has(failure.status));
				if (passing && retries < HUBSTAFF_MAX_RETRIES) {
					const wait = HUBSTAFF_RETRY_WAITS_MS[Math.min(retries, HUBSTAFF_RETRY_WAITS_MS.length - 1)];
					retries++;
					this.logger.warn(`${formatHubstaffFailure('fetch', failure)}: try ${retries + 1} in ${wait / 1000} s`);
					// Charged where the connection's other waits are, so time they share is taken once
					this.pacer.spendWait(key, budget, wait);
					await this.sleep(wait);
					continue;
				}

				if (isAxiosError(error)) {
					this.logger.warn(formatHubstaffFailure('fetch', failure));
					throw new HubstaffRequestException(failure);
				}
				throw error;
			}
		}
	}

	/**
	 * The pause a "too many requests" answer asks for: its `Retry-After`, two seconds when it gives none, at most
	 * {@link HUBSTAFF_MAX_RETRY_AFTER_MS}; `undefined` for any other outcome.
	 *
	 * @param error What the request threw.
	 */
	private pauseAsked(error: unknown): number | undefined {
		if (!isAxiosError(error) || error.response?.status !== HttpStatus.TOO_MANY_REQUESTS) {
			return undefined;
		}
		return Math.min(
			retryAfterMs(error.response.headers, this.now()) ?? HUBSTAFF_RETRY_WAITS_MS[0],
			HUBSTAFF_MAX_RETRY_AFTER_MS
		);
	}

	/**
	 * Follows a list's page cursor (`page_start_id` / `next_page_start_id`) until its last page, at most
	 * {@link HUBSTAFF_MAX_PAGES} pages, yielding each page as it comes so its records are processed before the next
	 * is read.
	 *
	 * @param path The list's path, with its own query if any.
	 * @param member The member of the answer the records are in (e.g. `projects`).
	 * @param read Reads one page's path.
	 * @param onBound Told where the list stopped when it reached the bound.
	 * @param startAt The cursor to start at, to continue a list an earlier read stopped.
	 */
	async *pages<T>(
		path: string,
		member: string,
		read: (pagePath: string) => Promise<Record<string, unknown>>,
		onBound?: (bound: IHubstaffListBound) => void,
		startAt?: string | number
	): AsyncGenerator<IHubstaffPage<T>> {
		let cursor = startAt;
		for (let page = 0; ; page++) {
			if (page >= HUBSTAFF_MAX_PAGES) {
				const bound = { path: path.split('?')[0], cursor };
				this.logger.warn(`Hubstaff list ${bound.path} stopped after ${HUBSTAFF_MAX_PAGES} pages at cursor ${cursor}`);
				onBound?.(bound);
				return;
			}
			const answer = await read(withPage(path, cursor));
			const items = Array.isArray(answer?.[member]) ? (answer[member] as T[]) : [];
			const next = (answer?.pagination as { next_page_start_id?: string | number } | undefined)?.next_page_start_id;
			yield { items, next: next ?? undefined };
			if (next === undefined || next === null || next === cursor) {
				return;
			}
			cursor = next;
		}
	}
}

/**
 * A list's path with the largest page and the cursor to start at. A `page_limit` the caller set is kept.
 *
 * @param path The list's path.
 * @param cursor The page to start at, if any.
 */
export function withPage(path: string, cursor?: string | number): string {
	const [base, query = ''] = path.split('?');
	const params = new URLSearchParams(query);
	if (!params.has('page_limit')) {
		params.set('page_limit', String(HUBSTAFF_PAGE_LIMIT));
	}
	if (cursor !== undefined && cursor !== null) {
		params.set('page_start_id', String(cursor));
	} else {
		params.delete('page_start_id');
	}
	// Hubstaff reads `time_slot[start]` literally: keep the brackets unencoded.
	return `${base}?${params.toString().replace(/%5B/gi, '[').replace(/%5D/gi, ']')}`;
}
