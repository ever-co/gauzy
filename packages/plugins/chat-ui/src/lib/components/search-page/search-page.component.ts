import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
	afterNextRender,
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	ElementRef,
	inject,
	input,
	signal,
	viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbIconModule, NbSelectModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { of, Subject, Subscription, timer } from 'rxjs';
import { distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import {
	ChatConversationKindEnum,
	ChatVisibilityEnum,
	IChatConversationWithState,
	IChatMessageWithRelations,
	IChatSearchResult
} from '@gauzy/contracts';
import { clipQuery, SearchSnippet, searchSnippet, searchTerms } from '../../chat-search';
import {
	CHAT_LINK,
	CHAT_SEARCH_IN_PARAM,
	CHAT_SEARCH_MAX_QUERY,
	CHAT_SEARCH_PAGE_SIZE,
	CHAT_SEARCH_PATH,
	CHAT_SEARCH_QUERY_PARAM,
	CHAT_SEARCH_TYPING_MS
} from '../../chat-ui.constants';
import { ChatPerson, conversationTitle, hasMessages, messageLink } from '../../chat-ui.helpers';
import { ChatPeople } from '../../services/chat-people.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { PersonAvatarComponent } from '../person-avatar/person-avatar.component';

/** What the page shows: the prompt, a first search under way, its hits, a conversation it may not search, a failure. */
export type SearchPageState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error';

/** What the URL asks for. */
interface AskedSearch {
	query: string;
	/** The one conversation to look in, or null for all of mine. */
	conversationId: string | null;
}

/** One hit as the list draws it. */
interface SearchHit {
	id: string;
	author: ChatPerson | null;
	authorName: string;
	/** The conversation's name without its `#` (the row draws the icon). */
	conversation: string;
	/** A direct conversation reads "Direct message with …". */
	direct: boolean;
	icon: string;
	inThread: boolean;
	at: Date | undefined;
	snippet: SearchSnippet;
	link: ReturnType<typeof messageLink>;
}

/**
 * `/pages/chat/search`: the messages of my conversations that hold any word of `?q=`, best match first, a page at a
 * time; `?in=<conversationId>` looks in one conversation. The URL is the whole state: typing (after a short pause, at
 * once on Enter) and picking a conversation write it, and the page searches whenever it changes, so a search can be
 * linked, reloaded and come back to. A hit is a link to the message's place: its conversation around it, and its
 * thread too when it is a reply.
 *
 * What matched is marked in the snippet as text runs, never as HTML: a message with markup in it reads as it was typed.
 */
@Component({
	selector: 'ngx-chat-search-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DatePipe,
		RouterLink,
		NbIconModule,
		NbSelectModule,
		NbSpinnerModule,
		TranslatePipe,
		PersonAvatarComponent
	],
	template: `
		<section class="view" data-test="search-view">
			<header class="header">
				<a class="back" [routerLink]="chatLink" [attr.aria-label]="'CHAT.VIEW.BACK' | translate"
					><nb-icon icon="arrow-back-outline"></nb-icon
				></a>
				<span class="header-icon"><nb-icon icon="search-outline"></nb-icon></span>
				<h5>{{ 'CHAT.SEARCH.TITLE' | translate }}</h5>
			</header>
			<div class="scroll">
				<div class="inner">
					<form class="bar" role="search" (submit)="$event.preventDefault(); typed.next(true)">
						<label class="box">
							<nb-icon icon="search-outline"></nb-icon>
							<input
								#box
								type="text"
								data-test="search-input"
								autocomplete="off"
								[attr.maxlength]="maxQuery"
								[placeholder]="'CHAT.SEARCH.PLACEHOLDER' | translate"
								[attr.aria-label]="'CHAT.SEARCH.TITLE' | translate"
								[value]="text()"
								(input)="onInput($event)"
							/>
							@if (text()) {
								<button
									type="button"
									class="clear"
									data-test="search-clear"
									[attr.aria-label]="'CHAT.SEARCH.CLEAR' | translate"
									(click)="clear()"
								>
									<nb-icon icon="close-outline"></nb-icon>
								</button>
							}
						</label>
						<nb-select
							class="scope"
							data-test="search-in"
							[attr.aria-label]="'CHAT.SEARCH.IN' | translate"
							[selected]="asked().conversationId ?? ''"
							(selectedChange)="pickConversation($event)"
						>
							<nb-option value="">{{ 'CHAT.SEARCH.IN_ALL' | translate }}</nb-option>
							@for (choice of choices(); track choice.id) {
								<nb-option [value]="choice.id">{{ choice.title }}</nb-option>
							}
						</nb-select>
					</form>

					@switch (state()) {
						@case ('idle') {
							<div class="state" data-test="search-idle">
								<h4>{{ 'CHAT.SEARCH.IDLE_TITLE' | translate }}</h4>
								<p>{{ 'CHAT.SEARCH.IDLE' | translate }}</p>
							</div>
						}
						@case ('loading') {
							<div class="loading" data-test="search-loading" [nbSpinner]="true"></div>
						}
						@case ('not-found') {
							<div class="state" role="alert" data-test="search-not-found">
								<p>{{ 'CHAT.VIEW.NOT_FOUND' | translate }}</p>
								<button type="button" class="button" (click)="pickConversation('')">
									{{ 'CHAT.SEARCH.EVERYWHERE' | translate }}
								</button>
							</div>
						}
						@case ('error') {
							<div class="state" role="alert" data-test="search-error">
								<p>{{ 'CHAT.SEARCH.ERROR' | translate }}</p>
								<button type="button" class="button" data-test="search-retry" (click)="run()">
									{{ 'CHAT.RETRY' | translate }}
								</button>
							</div>
						}
						@default {
							@if (hits().length === 0 && !hasMore()) {
								<div class="state" role="status" data-test="search-empty">
									<h4>{{ 'CHAT.SEARCH.EMPTY_TITLE' | translate: { query: shownQuery() } }}</h4>
									<p>{{ 'CHAT.SEARCH.EMPTY' | translate }}</p>
									@if (asked().conversationId) {
										<button
											type="button"
											class="button"
											data-test="search-everywhere"
											(click)="pickConversation('')"
										>
											{{ 'CHAT.SEARCH.EVERYWHERE' | translate }}
										</button>
									}
								</div>
							} @else {
								<section class="results" [class.stale]="searching()" [attr.aria-busy]="searching()">
									<header class="results-head">
										<h6>{{ 'CHAT.SEARCH.MESSAGES' | translate }}</h6>
										<span role="status" data-test="search-count">{{
											(count() === 1 ? 'CHAT.SEARCH.COUNT_ONE' : 'CHAT.SEARCH.COUNT')
												| translate: { count: count() }
										}}</span>
									</header>
									<ul class="hits">
										@for (hit of hits(); track hit.id) {
											<li>
												<a
													class="hit"
													[routerLink]="hit.link.commands"
													[queryParams]="hit.link.queryParams"
													[attr.data-test]="'hit-' + hit.id"
												>
													<ngx-chat-person-avatar
														[person]="hit.author"
														[fallbackName]="hit.authorName"
														size="medium"
													></ngx-chat-person-avatar>
													<span class="hit-text">
														<span class="hit-head">
															<span class="author">{{ hit.authorName }}</span>
															<span class="place" data-test="hit-place">
																@if (hit.direct) {
																	<span class="place-name">{{
																		'CHAT.DIALOG.DIRECT_WITH'
																			| translate: { name: hit.conversation }
																	}}</span>
																} @else {
																	<nb-icon [icon]="hit.icon"></nb-icon
																	><span class="place-name">{{
																		hit.conversation
																	}}</span>
																}
															</span>
															@if (hit.inThread) {
																<span class="place" data-test="hit-thread"
																	><nb-icon icon="message-square-outline"></nb-icon
																	>{{ 'CHAT.SEARCH.IN_THREAD' | translate }}</span
																>
															}
															<time
																[attr.datetime]="hit.at"
																[attr.title]="hit.at | date: 'medium'"
																>{{ hit.at | date: 'short' }}</time
															>
														</span>
														<span class="snippet" data-test="hit-snippet">
															@if (hit.snippet.files) {
																<nb-icon icon="attach-2-outline"></nb-icon>
															}
															@for (part of hit.snippet.parts; track $index) {
																@if (part.match) {
																	<mark>{{ part.text }}</mark>
																} @else {
																	<span>{{ part.text }}</span>
																}
															}
														</span>
													</span>
												</a>
											</li>
										}
									</ul>
									@if (hasMore()) {
										<div class="more">
											@if (moreFailed()) {
												<p role="alert" data-test="search-more-error">
													{{ 'CHAT.SEARCH.MORE_ERROR' | translate }}
												</p>
											}
											<button
												type="button"
												class="button"
												data-test="search-more"
												[disabled]="loadingMore() || searching()"
												(click)="more()"
											>
												{{ (moreFailed() ? 'CHAT.RETRY' : 'CHAT.SEARCH.MORE') | translate }}
											</button>
										</div>
									}
								</section>
							}
						}
					}
				</div>
			</div>
		</section>
	`,
	styles: [
		`
			/* Reads the page's own tokens (--chat-*), so it follows the light and the dark themes with it. */
			:host {
				display: block;
				height: 100%;
				min-height: 0;
			}
			.view {
				display: flex;
				flex-direction: column;
				height: 100%;
				min-height: 0;
			}
			/* The same bar as Unreads and Threads. */
			.header {
				display: flex;
				align-items: center;
				gap: 0.5rem;
				box-sizing: border-box;
				min-height: var(--chat-header-height);
				padding: 0.375rem 0.75rem 0.375rem 1.25rem;
				border-bottom: 1px solid var(--chat-border);
				flex: 0 0 auto;
			}
			.header h5 {
				flex: 1 1 auto;
				margin: 0;
				color: var(--chat-text);
				font-size: 0.9375rem;
				font-weight: 600;
			}
			.header-icon {
				display: inline-flex;
				color: var(--chat-text);
			}
			.header-icon nb-icon {
				font-size: 1rem;
			}
			.back {
				display: none;
				align-items: center;
				justify-content: center;
				width: 2rem;
				height: 2rem;
				margin-inline-start: -0.5rem;
				border-radius: 0.5rem;
				color: var(--chat-muted);
			}
			.back:hover {
				background: var(--chat-hover);
				color: var(--chat-text);
			}
			.scroll {
				flex: 1 1 auto;
				min-height: 0;
				overflow-y: auto;
				container-type: inline-size;
			}
			.inner {
				max-width: 48rem;
				margin: 0 auto;
				padding: 1.5rem 2rem 2.5rem;
			}
			.bar {
				display: flex;
				gap: 0.5rem;
				margin: 0;
			}
			.box {
				display: flex;
				flex: 1 1 auto;
				align-items: center;
				gap: 0.5rem;
				box-sizing: border-box;
				min-width: 0;
				height: 2.25rem;
				margin: 0;
				padding: 0 0.375rem 0 0.75rem;
				border: 1px solid var(--chat-border-strong);
				border-radius: var(--border-radius);
				background: var(--chat-bg);
				color: var(--chat-muted);
				cursor: text;
				transition: border-color 0.12s ease;
			}
			.box:focus-within {
				border-color: var(--chat-accent);
				box-shadow: 0 0 0 3px var(--chat-accent-soft);
			}
			.box nb-icon {
				flex: 0 0 auto;
				font-size: 1rem;
			}
			/* The app styles every text input (border, fill, padding, focus ring): none of that belongs inside the box. */
			.box input,
			.box input:hover,
			.box input:focus {
				flex: 1 1 auto;
				width: auto;
				min-width: 0;
				height: 100% !important;
				margin: 0 !important;
				padding: 0 !important;
				border: 0 !important;
				border-radius: 0 !important;
				outline: 0 !important;
				box-shadow: none !important;
				background: transparent !important;
				appearance: none;
				color: var(--chat-text);
				font: inherit;
				font-size: 0.875rem;
			}
			.box input::placeholder {
				color: var(--chat-muted);
				opacity: 1;
			}
			.clear {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				justify-content: center;
				width: 1.5rem;
				height: 1.5rem;
				padding: 0;
				border: 0;
				border-radius: 0.375rem;
				background: transparent;
				color: inherit;
				cursor: pointer;
			}
			.clear:hover,
			.clear:focus-visible {
				background: var(--chat-hover);
				color: var(--chat-text);
			}
			.scope {
				flex: 0 0 13rem;
				min-width: 0;
				max-width: none;
			}
			/* The app's theme gives every select a form-field height (with !important): here it is as high as the box beside it. */
			:host ::ng-deep nb-select.scope .select-button {
				width: 100%;
				min-width: 0 !important;
				height: 2.25rem;
				min-height: 2.25rem !important;
			}
			.state {
				display: flex;
				flex-direction: column;
				align-items: flex-start;
				padding: 2rem 0.75rem;
			}
			.state h4 {
				margin: 0 0 0.25rem;
				color: var(--chat-text);
				font-size: 1rem;
				font-weight: 600;
				line-height: 1.5rem;
				overflow-wrap: anywhere;
			}
			.state p {
				max-width: 34rem;
				margin: 0;
				color: var(--chat-muted);
				font-size: 0.875rem;
				line-height: 1.375rem;
			}
			.state .button {
				margin-top: 1rem;
			}
			.loading {
				min-height: 8rem;
			}
			.results {
				padding-top: 1.5rem;
				transition: opacity 0.12s ease;
			}
			/* The hits of the search before, while the next one runs. */
			.results.stale {
				opacity: 0.55;
			}
			.results-head {
				display: flex;
				align-items: baseline;
				gap: 0.5rem;
				padding: 0 0.75rem 0.5rem;
				border-bottom: 1px solid var(--chat-border);
				color: var(--chat-muted);
				font-size: 0.75rem;
				font-variant-numeric: tabular-nums;
			}
			.results-head h6 {
				margin: 0;
				color: var(--chat-text);
				font-size: 0.8125rem;
				font-weight: 600;
			}
			.hits {
				margin: 0;
				padding: 0;
				list-style: none;
			}
			.hits li {
				padding: 0.25rem 0;
				border-bottom: 1px solid var(--chat-border);
			}
			.hits li:last-child {
				border-bottom: 0;
			}
			.hit {
				display: flex;
				align-items: flex-start;
				gap: 0.75rem;
				padding: 0.75rem;
				border-radius: var(--border-radius);
				color: var(--chat-text);
				text-decoration: none;
				transition: background-color 0.1s ease;
			}
			.hit:hover,
			.hit:focus-visible {
				background: var(--chat-hover);
				color: var(--chat-text);
				text-decoration: none;
			}
			.hit:focus-visible,
			.button:focus-visible,
			.clear:focus-visible {
				outline: 2px solid var(--chat-accent);
				outline-offset: -2px;
			}
			.hit-text {
				display: flex;
				flex: 1 1 auto;
				flex-direction: column;
				gap: 0.25rem;
				min-width: 0;
			}
			.hit-head {
				display: flex;
				align-items: center;
				gap: 0.75rem;
				min-width: 0;
				color: var(--chat-muted);
				font-size: 0.75rem;
				line-height: 1.25rem;
			}
			.author {
				flex: 0 1 auto;
				overflow: hidden;
				color: var(--chat-text);
				font-size: 0.8125rem;
				font-weight: 600;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			.place {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				gap: 0.25rem;
				white-space: nowrap;
			}
			.place[data-test='hit-place'] {
				flex: 0 1 auto;
				min-width: 0;
			}
			.place-name {
				overflow: hidden;
				text-overflow: ellipsis;
			}
			.place nb-icon {
				flex: 0 0 auto;
				font-size: 0.875rem;
			}
			.hit-head time {
				flex: 0 0 auto;
				margin-inline-start: auto;
				font-variant-numeric: tabular-nums;
				white-space: nowrap;
			}
			.snippet {
				display: -webkit-box;
				overflow: hidden;
				-webkit-box-orient: vertical;
				-webkit-line-clamp: 3;
				color: var(--chat-text);
				font-size: 0.8125rem;
				line-height: 1.25rem;
				overflow-wrap: anywhere;
			}
			.snippet nb-icon {
				margin-inline-end: 0.25rem;
				color: var(--chat-muted);
				font-size: 0.875rem;
				vertical-align: text-bottom;
			}
			/* What matched carries the tint of the highlighted message it leads to. */
			.snippet mark {
				padding: 0;
				border-radius: 0.125rem;
				background: var(--chat-accent-soft-2);
				color: inherit;
				font-weight: 600;
			}
			.more {
				display: flex;
				flex-direction: column;
				align-items: center;
				gap: 0.5rem;
				padding-top: 1rem;
			}
			.more p {
				margin: 0;
				color: var(--chat-danger);
				font-size: 0.8125rem;
			}
			.button {
				display: inline-flex;
				align-items: center;
				height: 2rem;
				padding: 0 0.875rem;
				border: 0;
				border-radius: 0.5rem;
				background: var(--chat-hover);
				color: var(--chat-text);
				font: inherit;
				font-size: 0.8125rem;
				font-weight: 500;
				cursor: pointer;
				transition: background-color 0.1s ease;
			}
			.button:hover:not(:disabled) {
				background: var(--chat-active-tint);
			}
			.button:disabled {
				opacity: 0.5;
				cursor: default;
			}
			@container (max-width: 40rem) {
				.inner {
					padding: 1rem 0.75rem 2rem;
				}
				.bar {
					flex-direction: column;
				}
				.scope {
					flex: 0 0 auto;
				}
				.hit-head {
					flex-wrap: wrap;
					gap: 0 0.75rem;
				}
			}
			@media (max-width: 960px) {
				.back {
					display: inline-flex;
				}
			}
			@media (max-width: 600px) {
				.header {
					padding-left: 0.75rem;
				}
			}
			@media (prefers-reduced-motion: reduce) {
				.box,
				.hit,
				.button,
				.results {
					transition: none;
				}
			}
		`
	]
})
export class SearchPageComponent {
	private readonly api = inject(ChatUiService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	/** My conversations (the only ones a search looks in), for their names and the choice of one. */
	readonly conversations = input.required<readonly IChatConversationWithState[]>();
	readonly people = input.required<ChatPeople>();
	readonly conversationNames = input<ReadonlyMap<string, string>>(new Map());
	readonly meEmployeeId = input<string | null>(null);
	readonly untitled = input('Conversation');

	protected readonly chatLink = CHAT_LINK;
	protected readonly maxQuery = CHAT_SEARCH_MAX_QUERY;

	private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

	/** What the box holds; the URL follows it. */
	protected readonly text = signal('');
	/** A key was pressed (false), or the search was asked for with Enter (true: no pause). */
	protected readonly typed = new Subject<boolean>();
	/** The query this page wrote to the URL last: when the URL then says so, the box may already hold more. */
	private written: string | null = null;

	protected readonly asked = signal<AskedSearch>({ query: '', conversationId: null });
	protected readonly state = signal<SearchPageState>('idle');
	/** A search runs while the hits of the one before still show. */
	protected readonly searching = signal(false);
	protected readonly loadingMore = signal(false);
	protected readonly moreFailed = signal(false);
	/** The query the hits shown answer. */
	protected readonly shownQuery = signal('');
	private readonly messages = signal<readonly IChatMessageWithRelations[]>([]);
	private readonly total = signal(0);
	protected readonly hasMore = signal(false);
	/** Where the next page starts among the matches. */
	private nextSkip = 0;
	private request: Subscription | null = null;

	/** How many messages match: the platform's count while pages are left, then the messages it really answered. */
	protected readonly count = computed(() =>
		this.hasMore() ? Math.max(this.total(), this.messages().length) : this.messages().length
	);

	/** The conversations to choose from, in the order of the list (a direct one nobody has written in holds nothing to find). */
	protected readonly choices = computed(() =>
		this.conversations()
			.filter(
				(conversation) => conversation.kind !== ChatConversationKindEnum.DIRECT || hasMessages(conversation)
			)
			.map((conversation) => ({ id: String(conversation.id), title: this.titleOf(conversation) }))
	);

	protected readonly hits = computed<SearchHit[]>(() => {
		const people = this.people();
		const names = this.conversationNames();
		const query = this.shownQuery();
		const byId = new Map(this.conversations().map((conversation) => [String(conversation.id), conversation]));
		return this.messages().map((message) => {
			const conversation = byId.get(String(message.conversationId));
			const channel = conversation?.kind === ChatConversationKindEnum.CHANNEL;
			const title = conversation ? this.titleOf(conversation) : this.untitled();
			const author =
				(message.authorEmployeeId ? people.byEmployee.get(String(message.authorEmployeeId)) : null) ??
				(message.authorUserId ? people.byUser.get(String(message.authorUserId)) : null) ??
				null;
			return {
				id: String(message.id),
				author,
				authorName: author?.name ?? '…',
				conversation: channel ? title.replace(/^#/, '') : title,
				direct: conversation?.kind === ChatConversationKindEnum.DIRECT,
				icon: !channel
					? 'people-outline'
					: conversation.visibility === ChatVisibilityEnum.PRIVATE
						? 'lock-outline'
						: 'hash-outline',
				inThread: !!message.threadRootId,
				at: message.createdAt,
				snippet: searchSnippet(message, query, people.byEmployee, names),
				link: messageLink(message)
			};
		});
	});

	constructor() {
		this.route.queryParamMap
			.pipe(
				map((params) => ({
					query: clipQuery(params.get(CHAT_SEARCH_QUERY_PARAM) ?? '', CHAT_SEARCH_MAX_QUERY),
					conversationId: params.get(CHAT_SEARCH_IN_PARAM) || null
				})),
				distinctUntilChanged((a, b) => a.query === b.query && a.conversationId === b.conversationId),
				takeUntilDestroyed()
			)
			.subscribe((asked) => {
				this.asked.set(asked);
				// Arrived by a link, or by Back: the box takes the query. After its own keys it keeps what was typed since.
				if (asked.query !== this.written) this.text.set(asked.query);
				this.written = asked.query;
				this.run();
			});
		this.typed
			.pipe(
				switchMap((now) => (now ? of(now) : timer(CHAT_SEARCH_TYPING_MS).pipe(map(() => now)))),
				takeUntilDestroyed()
			)
			.subscribe((now) => this.askForText(now));
		// Opened without a query: the next thing is to type one.
		afterNextRender(() => {
			if (!this.text()) this.box().nativeElement.focus();
		});
	}

	protected onInput(event: Event): void {
		this.text.set((event.target as HTMLInputElement).value);
		this.typed.next(false);
	}

	protected clear(): void {
		this.text.set('');
		this.typed.next(true);
		this.box().nativeElement.focus();
	}

	protected pickConversation(conversationId: string): void {
		this.ask({ query: this.text().trim(), conversationId: conversationId || null });
	}

	/** Searches for what the box holds; Enter on the same query searches again. */
	private askForText(now: boolean): void {
		const { query, conversationId } = this.asked();
		const text = this.text().trim();
		if (text !== query) this.ask({ query: text, conversationId });
		else if (now) this.run();
	}

	/** Writes a search to the URL, in place of the one there: Back leaves the page, not the last letter. */
	private ask({ query, conversationId }: AskedSearch): void {
		this.written = query;
		void this.router.navigate([CHAT_LINK, CHAT_SEARCH_PATH], {
			queryParams: { [CHAT_SEARCH_QUERY_PARAM]: query || null, [CHAT_SEARCH_IN_PARAM]: conversationId },
			replaceUrl: true
		});
	}

	/** Reads the first page of what the URL asks for; an answer to an earlier question is dropped. */
	protected run(): void {
		this.request?.unsubscribe();
		this.request = null;
		this.loadingMore.set(false);
		this.moreFailed.set(false);
		const { query, conversationId } = this.asked();
		// Nothing typed, or only signs the platform leaves out of a query (a lone quote, an @): it is not asked then, as it
		// would answer every message there is.
		if (!searchTerms(query).length) {
			this.searching.set(false);
			this.show(query, { messages: [], total: 0, hasMore: false });
			this.state.set(query ? 'ready' : 'idle');
			return;
		}
		// The hits of the search before stay until the next ones are here: the list does not blink at every key.
		if (this.state() === 'ready' && this.messages().length) this.searching.set(true);
		else this.state.set('loading');
		this.request = this.read(0).subscribe({
			next: (page) => {
				this.searching.set(false);
				this.show(query, page);
				this.nextSkip = CHAT_SEARCH_PAGE_SIZE;
				this.state.set('ready');
			},
			error: (error: HttpErrorResponse) => {
				this.searching.set(false);
				// The conversation of `?in=` is not one of mine (404), or no conversation's id at all (400).
				this.state.set(
					conversationId && (error?.status === 404 || error?.status === 400) ? 'not-found' : 'error'
				);
			}
		});
	}

	/** The next page of the hits shown. */
	protected more(): void {
		if (!this.hasMore() || this.loadingMore() || this.searching()) return;
		this.loadingMore.set(true);
		this.moreFailed.set(false);
		this.request = this.read(this.nextSkip).subscribe({
			next: (page) => {
				this.loadingMore.set(false);
				this.nextSkip += CHAT_SEARCH_PAGE_SIZE;
				// A message written meanwhile moves the matches along: one shown already may come again.
				const shown = new Set(this.messages().map((message) => String(message.id)));
				const added = page.messages.filter((message) => !shown.has(String(message.id)));
				this.show(this.shownQuery(), { ...page, messages: [...this.messages(), ...added] });
			},
			error: () => {
				this.loadingMore.set(false);
				this.moreFailed.set(true);
			}
		});
	}

	private read(skip: number) {
		const { query, conversationId } = this.asked();
		return this.api
			.search({ q: query, ...(conversationId ? { conversationId } : {}), limit: CHAT_SEARCH_PAGE_SIZE, skip })
			.pipe(takeUntilDestroyed(this.destroyRef));
	}

	private show(query: string, page: Pick<IChatSearchResult, 'messages' | 'total' | 'hasMore'>): void {
		this.shownQuery.set(query);
		this.messages.set(page.messages);
		this.total.set(page.total);
		this.hasMore.set(page.hasMore);
	}

	private titleOf(conversation: IChatConversationWithState): string {
		return conversationTitle(conversation, this.people().byEmployee, this.meEmployeeId(), this.untitled());
	}
}
