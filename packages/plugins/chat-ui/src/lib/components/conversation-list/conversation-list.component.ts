import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, Injector, input, output, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { NbIconModule, NbPopoverModule, NbToggleModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ChatConversationKindEnum, ChatNotifyLevelEnum, ChatVisibilityEnum, IChatCategory, IChatConversationWithState, IChatMemberState } from '@gauzy/contracts';
import { ToastrService } from '@gauzy/ui-core/core';
import { sortCategories } from '../../chat-categories';
import { CHAT_COLLAPSED_SECTIONS_KEY, CHAT_LINK, CHAT_NOTIFY_LEVELS, CHAT_SEARCH_PATH, CHAT_THREADS_PATH, CHAT_UNREADS_PATH } from '../../chat-ui.constants';
import { apiErrorMessage, ChatPerson, conversationPerson, conversationTitle, groupShortTitle, hasMessages, isUnread, otherMemberCount } from '../../chat-ui.helpers';
import { ChatPeople } from '../../services/chat-people.service';
import { CHAT_TONES, ChatPreferencesService, isChatTone } from '../../services/chat-preferences.service';
import type { ChatTone } from '../../services/chat-preferences.service';
import { ChatSoundService } from '../../services/chat-sound.service';
import { ChatUiService } from '../../services/chat-ui.service';
import { PersonAvatarComponent } from '../person-avatar/person-avatar.component';

export type ChatListView = 'conversation' | 'unreads' | 'threads' | 'search';

/** One collapsible block of the sidebar. */
interface ChatListSection {
	key: string;
	/** A category's own name; null for a built-in section (its label is translated). */
	name: string | null;
	labelKey: string;
	add: 'channel' | 'direct' | null;
	conversations: IChatConversationWithState[];
}

/**
 * The sections that always open expanded when the page loads: the person may fold them, but only until the next
 * visit (their folded state is never remembered, and one remembered from before is ignored).
 */
const OPEN_ON_LOAD_SECTIONS: ReadonlySet<string> = new Set(['channels', 'direct']);

function readCollapsed(): Set<string> {
	try {
		const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CHAT_COLLAPSED_SECTIONS_KEY) : null;
		const keys = raw ? (JSON.parse(raw) as unknown) : [];
		return new Set(Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && !OPEN_ON_LOAD_SECTIONS.has(key)) : []);
	} catch {
		return new Set();
	}
}

/**
 * Whether the browser runs on a Mac or an iOS device (the shortcut label then reads ⌘K): from the User-Agent Client
 * Hints where the browser has them, else from the deprecated `navigator.platform`.
 */
function isApplePlatform(): boolean {
	if (typeof navigator === 'undefined') return false;
	const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
	return /Mac|iP(hone|ad|od)/i.test(hinted || navigator.platform || '');
}

/** Whether a key went to a place that edits text (an input, a text box, a select, an editable element). */
function isEditable(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	if (!element?.tagName) return false;
	return /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.isContentEditable;
}

function writeCollapsed(keys: ReadonlySet<string>): void {
	try {
		const remembered = [...keys].filter((key) => !OPEN_ON_LOAD_SECTIONS.has(key));
		if (typeof localStorage !== 'undefined') localStorage.setItem(CHAT_COLLAPSED_SECTIONS_KEY, JSON.stringify(remembered));
	} catch {
		// Storage refused (a private window, a full quota): the sections simply open expanded next time.
	}
}

/**
 * The left pane, laid out as chat apps do: the workspace header with its compose actions, a "Jump to…" filter
 * (Ctrl/⌘+K), Unreads, Threads and the message search, then the sections (favourites, the channels by category, the
 * direct messages) with an add button each. Every section collapses (its header then counts its unread conversations). Channels and
 * Direct messages always open expanded when the page loads; for favourites and channel categories, which are
 * collapsed is remembered per browser. Alt+↑ / Alt+↓ moves to the previous / next conversation. A conversation's row
 * has a menu with my notification level for it, the same setting as in the conversation's header.
 */
@Component({
	selector: 'ngx-chat-conversation-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: {
		'(document:keydown)': 'onDocumentKey($event)',
		'(document:click)': 'onDocumentClick($event)'
	},
	imports: [NgTemplateOutlet, RouterLink, NbIconModule, NbPopoverModule, NbToggleModule, NbTooltipModule, TranslatePipe, PersonAvatarComponent],
	template: `
		<div class="list" data-test="chat-list">
			<header class="workspace">
				<h2 class="workspace-name">{{ 'CHAT.TITLE' | translate }}</h2>
				<button type="button" class="icon-button" data-test="new-channel" [nbTooltip]="'CHAT.LIST.NEW_CHANNEL' | translate" [attr.aria-label]="'CHAT.LIST.NEW_CHANNEL' | translate" (click)="newChannel.emit()">
					<nb-icon icon="hash-outline"></nb-icon>
				</button>
				<button type="button" class="icon-button" data-test="new-message" [nbTooltip]="'CHAT.LIST.NEW_MESSAGE' | translate" [attr.aria-label]="'CHAT.LIST.NEW_MESSAGE' | translate" (click)="newDirect.emit()">
					<nb-icon icon="edit-2-outline"></nb-icon>
				</button>
				<button
					type="button"
					class="icon-button"
					data-test="chat-preferences"
					[nbPopover]="preferencesMenu"
					nbPopoverTrigger="click"
					nbPopoverPlacement="bottom-start"
					[attr.title]="'CHAT.LIST.PREFERENCES.TITLE' | translate"
					[attr.aria-label]="'CHAT.LIST.PREFERENCES.TITLE' | translate"
					aria-haspopup="true"
					[attr.aria-expanded]="preferencesOpen()"
					(nbPopoverShowStateChange)="onPreferencesShown($event.isShown)"
				>
					<nb-icon icon="settings-2-outline"></nb-icon>
				</button>
			</header>

			<ng-template #preferencesMenu>
				<div class="preferences" data-test="chat-preferences-menu">
					<div class="preferences-head">
						<span class="preferences-title">{{ 'CHAT.LIST.PREFERENCES.TITLE' | translate }}</span>
						<span class="preferences-note">{{ 'CHAT.LIST.PREFERENCES.NOTE' | translate }}</span>
					</div>
					<!-- Each line under a setting says what it does while on, and what is missed while off. -->
					<nb-toggle class="preference" data-test="preference-sound" [checked]="preferences.sound()" (checkedChange)="preferences.set('sound', $event)">
						<span class="preference-label">{{ 'CHAT.LIST.PREFERENCES.SOUND' | translate }}</span>
						<span class="preference-hint">{{ (preferences.sound() ? 'CHAT.LIST.PREFERENCES.SOUND_ON' : 'CHAT.LIST.PREFERENCES.SOUND_OFF') | translate }}</span>
					</nb-toggle>
					<!-- Which sound plays. Its list opens inside this panel, not as an overlay: an overlay would count as a
					     click outside and close the panel, and the browser's own list cannot take the app's look. -->
					<div class="preference-tone" [class.off]="!preferences.sound()">
						<span class="preference-tone-label" id="chat-tone-label">{{ 'CHAT.LIST.PREFERENCES.TONE' | translate }}</span>
						<button
							#toneTrigger
							type="button"
							class="tone-trigger"
							data-test="preference-tone"
							aria-haspopup="listbox"
							aria-labelledby="chat-tone-label chat-tone-current"
							aria-controls="chat-tone-list"
							[attr.aria-expanded]="toneListOpen()"
							(click)="toggleToneList(toneTrigger)"
							(keydown)="onToneTriggerKey($event, toneTrigger)"
						>
							<span id="chat-tone-current">{{ toneKey(preferences.tone()) | translate }}</span>
							<nb-icon class="tone-caret" [class.open]="toneListOpen()" icon="arrow-ios-downward-outline"></nb-icon>
						</button>
					</div>
					@if (toneListOpen()) {
						<div
							class="tone-list"
							id="chat-tone-list"
							role="listbox"
							aria-labelledby="chat-tone-label"
							data-test="preference-tone-list"
							(keydown)="onToneListKey($event, toneTrigger)"
						>
							@for (tone of tones; track tone) {
								@let picked = tone === preferences.tone();
								<!-- One stop for Tab, on the sound that has the focus (the picked one until the arrows move it);
								     moving only focuses, picking (and playing) waits for Enter, Space or a click. -->
								<button
									type="button"
									class="tone-option"
									role="option"
									[class.picked]="picked"
									[attr.aria-selected]="picked"
									[attr.tabindex]="tone === (focusedTone() ?? preferences.tone()) ? 0 : -1"
									[attr.data-test]="'tone-' + tone"
									(focus)="focusedTone.set(tone)"
									(click)="pickTone(tone, toneTrigger)"
								>
									<span>{{ toneKey(tone) | translate }}</span>
									@if (picked) {
										<nb-icon icon="checkmark-outline"></nb-icon>
									}
								</button>
							}
						</div>
					}
					<nb-toggle class="preference" data-test="preference-flash" [checked]="preferences.flash()" (checkedChange)="preferences.set('flash', $event)">
						<span class="preference-label">{{ 'CHAT.LIST.PREFERENCES.FLASH' | translate }}</span>
						<span class="preference-hint">{{ (preferences.flash() ? 'CHAT.LIST.PREFERENCES.FLASH_ON' : 'CHAT.LIST.PREFERENCES.FLASH_OFF') | translate }}</span>
					</nb-toggle>
					<nb-toggle class="preference" data-test="preference-counts" [checked]="preferences.counts()" (checkedChange)="preferences.set('counts', $event)">
						<span class="preference-label">{{ 'CHAT.LIST.PREFERENCES.COUNTS' | translate }}</span>
						<span class="preference-hint">{{ (preferences.counts() ? 'CHAT.LIST.PREFERENCES.COUNTS_ON' : 'CHAT.LIST.PREFERENCES.COUNTS_OFF') | translate }}</span>
					</nb-toggle>
					<button type="button" class="preferences-test" data-test="preference-test-sound" (click)="sound.preview()">
						<nb-icon icon="volume-up-outline"></nb-icon>
						{{ 'CHAT.LIST.PREFERENCES.TEST_SOUND' | translate }}
					</button>
				</div>
			</ng-template>

			<label class="jump">
				<nb-icon icon="search-outline"></nb-icon>
				<input
					#search
					type="text"
					data-test="jump-to"
					autocomplete="off"
					[placeholder]="'CHAT.LIST.JUMP_TO' | translate"
					[attr.aria-label]="'CHAT.LIST.JUMP_TO' | translate"
					[value]="query()"
					(input)="query.set(asInput($event).value)"
					(keydown)="onSearchKey($event)"
				/>
				@if (query()) {
					<button type="button" class="clear" [attr.aria-label]="'CHAT.VIEW.CLOSE' | translate" (click)="clearSearch()"><nb-icon icon="close-outline"></nb-icon></button>
				} @else {
					<kbd>{{ shortcut }}</kbd>
				}
			</label>

			<div class="scroll">
				@if (query()) {
					<h3 class="results-title">{{ 'CHAT.LIST.RESULTS' | translate }}</h3>
					@for (conversation of matches(); track conversation.id) {
						<ng-container *ngTemplateOutlet="row; context: { $implicit: conversation, section: 'results' }"></ng-container>
					} @empty {
						<p class="empty">{{ 'CHAT.LIST.NO_MATCHES' | translate: { query: query() } }}</p>
					}
					<!-- This box finds conversations by name; what was said in them is one step further. -->
					@if (query().trim(); as words) {
						<a class="row search-for" [routerLink]="searchLink" [queryParams]="{ q: words }" data-test="search-for" (click)="clearSearch()">
							<span class="row-icon"><nb-icon icon="search-outline"></nb-icon></span>
							<span class="title">{{ 'CHAT.LIST.SEARCH_FOR' | translate: { query: words } }}</span>
						</a>
					}
				} @else {
					<nav class="views">
						<a class="row view" [class.active]="view() === 'unreads'" [routerLink]="unreadsLink" data-test="view-unreads">
							<span class="row-icon"><nb-icon icon="radio-button-on-outline"></nb-icon></span>
							<span class="title">{{ 'CHAT.LIST.UNREADS' | translate }}</span>
							@if (unreadCount() > 0) {
								<span class="count">{{ unreadCount() }}</span>
							}
						</a>
						<a class="row view" [class.active]="view() === 'threads'" [routerLink]="threadsLink" data-test="view-threads">
							<span class="row-icon"><nb-icon icon="message-square-outline"></nb-icon></span>
							<span class="title">{{ 'CHAT.LIST.THREADS' | translate }}</span>
							@if (threadCount() > 0) {
								<span class="count mention">{{ threadCount() }}</span>
							}
						</a>
						<a class="row view" [class.active]="view() === 'search'" [routerLink]="searchLink" data-test="view-search">
							<span class="row-icon"><nb-icon icon="search-outline"></nb-icon></span>
							<span class="title">{{ 'CHAT.LIST.SEARCH' | translate }}</span>
						</a>
					</nav>

					@for (section of sections(); track section.key) {
						@let label = section.name ?? (section.labelKey | translate);
						@let collapsed = isCollapsed(section.key);
						<section class="section" [attr.data-test]="'section-' + section.key">
							<div class="section-header">
								<button
									type="button"
									class="section-toggle"
									[attr.aria-expanded]="!collapsed"
									[attr.aria-label]="'CHAT.LIST.TOGGLE_SECTION' | translate: { name: label }"
									(click)="toggle(section.key)"
								>
									<nb-icon class="caret" [class.collapsed]="collapsed" icon="arrow-ios-downward-outline"></nb-icon>
									<span>{{ label }}</span>
									@if (collapsed) {
										@let hidden = unreadIn(section);
										@if (hidden > 0) {
											<span class="count section-count" [attr.aria-label]="'CHAT.LIST.UNREAD_IN' | translate: { count: hidden }">{{ hidden }}</span>
										}
									}
								</button>
								@if (section.add === 'channel') {
									<button type="button" class="section-add" [nbTooltip]="'CHAT.LIST.ADD_CHANNEL' | translate" [attr.aria-label]="'CHAT.LIST.ADD_CHANNEL' | translate" (click)="newChannel.emit()">
										<nb-icon icon="plus-outline"></nb-icon>
									</button>
								} @else if (section.add === 'direct') {
									<button type="button" class="section-add" [nbTooltip]="'CHAT.LIST.ADD_DIRECT' | translate" [attr.aria-label]="'CHAT.LIST.ADD_DIRECT' | translate" (click)="newDirect.emit()">
										<nb-icon icon="plus-outline"></nb-icon>
									</button>
								}
							</div>
							@for (conversation of shown(section); track conversation.id) {
								<ng-container *ngTemplateOutlet="row; context: { $implicit: conversation, section: section.key }"></ng-container>
							}
							@if (!collapsed) {
								@if (section.key === 'channels' && section.conversations.length === 0) {
									<p class="empty">{{ 'CHAT.LIST.NO_CHANNELS' | translate }}</p>
								}
								@if (section.key === 'direct' && section.conversations.length === 0) {
									<p class="empty">{{ 'CHAT.LIST.NO_DIRECT' | translate }}</p>
								}
								@if (section.key === lastChannelSection()) {
									<button type="button" class="row add-row" data-test="browse-channels" (click)="browse.emit()">
										<span class="row-icon add-icon"><nb-icon icon="search-outline"></nb-icon></span>
										<span class="title">{{ 'CHAT.LIST.BROWSE' | translate }}</span>
									</button>
									@if (canManageCategories()) {
										<button type="button" class="row add-row" data-test="manage-categories" (click)="manageCategories.emit()">
											<span class="row-icon add-icon"><nb-icon icon="folder-outline"></nb-icon></span>
											<span class="title">{{ 'CHAT.CATEGORIES.TITLE' | translate }}</span>
										</button>
									}
								}
								@if (section.key === 'direct') {
									<button type="button" class="row add-row" (click)="newDirect.emit()">
										<span class="row-icon add-icon"><nb-icon icon="plus-outline"></nb-icon></span>
										<span class="title">{{ 'CHAT.LIST.NEW_MESSAGE' | translate }}</span>
									</button>
								}
							}
						</section>
					}
				}
			</div>
		</div>

		<ng-template #row let-conversation let-section="section">
			@let person = personOf(conversation);
			<div class="row-host">
				<a
					class="row"
					[class.active]="conversation.id === activeId()"
					[class.unread]="unread(conversation)"
					[class.muted]="conversation.state?.notifyLevel === mutedLevel"
					[class.has-menu]="!!conversation.state"
					[routerLink]="link(conversation.id)"
					[attr.data-test]="'conversation-' + conversation.id"
					(click)="query() && clearSearch()"
				>
					@let others = othersOf(conversation);
					<span class="row-icon">
						@if (conversation.kind === 'channel') {
							<nb-icon [icon]="conversation.visibility === privateVisibility ? 'lock-outline' : 'hash-outline'"></nb-icon>
						} @else if (conversation.kind === 'group' && others > 0) {
							<!-- A group: how many people besides me, on a tile the size of an avatar. -->
							<span class="group-count" aria-hidden="true">{{ others }}</span>
						} @else if (conversation.kind === 'group' || !person) {
							<nb-icon icon="people-outline"></nb-icon>
						} @else {
							<ngx-chat-person-avatar [person]="person" size="tiny"></ngx-chat-person-avatar>
						}
					</span>
					<!-- A direct or group row may be cut short: hovering it tells every name. -->
					<span class="title" [attr.title]="conversation.kind === 'channel' ? null : title(conversation)">{{ rowTitle(conversation) }}</span>
					@if (conversation.state?.notifyLevel === mutedLevel) {
						<nb-icon class="muted-icon" icon="bell-off-outline"></nb-icon>
					}
					@if (conversation.state?.mentionCount > 0) {
						<span class="count mention">{{ conversation.state.mentionCount }}</span>
					} @else if (conversation.state?.unreadCount > 0) {
						<span class="count">{{ conversation.state.unreadCount }}</span>
					}
				</a>
				<!-- A member's own setting: none for a conversation I am not in. -->
				@if (conversation.state) {
					@let key = section + ':' + conversation.id;
					@let open = rowMenu() === key;
					@let label = 'CHAT.LIST.NOTIFY_FOR' | translate: { name: title(conversation) };
					<button
						#rowMore
						type="button"
						class="row-more"
						aria-haspopup="menu"
						[class.open]="open"
						[attr.data-test]="'row-menu-' + conversation.id"
						[attr.title]="'CHAT.VIEW.NOTIFY' | translate"
						[attr.aria-label]="label"
						[attr.aria-expanded]="open"
						(click)="toggleRowMenu(key, rowMore)"
					>
						<nb-icon icon="more-horizontal-outline"></nb-icon>
					</button>
					@if (open) {
						@let current = conversation.state.notifyLevel ?? allLevel;
						<div class="row-menu" role="menu" data-test="row-menu" [attr.aria-label]="label" (keydown)="onRowMenuKey($event)">
							<span class="row-menu-title" aria-hidden="true">{{ 'CHAT.VIEW.NOTIFY' | translate }}</span>
							@for (level of notifyLevels; track level.value) {
								<button
									type="button"
									class="row-menu-item"
									role="menuitemradio"
									tabindex="-1"
									[attr.aria-checked]="current === level.value"
									[attr.data-test]="'notify-' + level.value"
									(click)="setNotifyLevel(conversation, level.value)"
								>
									<nb-icon [icon]="level.icon"></nb-icon>
									<span>{{ level.labelKey | translate }}</span>
									@if (current === level.value) {
										<nb-icon icon="checkmark-outline"></nb-icon>
									}
								</button>
							}
						</div>
					}
				}
			</div>
		</ng-template>
	`,
	styles: [
		`
			:host {
				display: block;
				height: 100%;
			}
			.list {
				display: flex;
				flex-direction: column;
				height: 100%;
				min-height: 0;
				background: var(--chat-sidebar-bg, transparent);
			}
			/*
			 * One inset lines everything up: the sidebar's content sits 0.75rem from its edges, and every row's icon
			 * column (1.25rem, then a 0.5rem gap) starts 0.5rem into the row, so the header title, the search icon,
			 * the row icons, the section carets and the empty texts share the same left edges.
			 */
			.workspace {
				display: flex;
				align-items: center;
				gap: 0.125rem;
				height: var(--chat-header-height, 3.5rem);
				padding: 0 0.75rem 0 1.25rem;
				border-bottom: 1px solid var(--chat-border, rgba(127, 127, 127, 0.2));
				flex: 0 0 auto;
			}
			.workspace-name {
				flex: 1 1 auto;
				margin: 0;
				color: var(--chat-text, inherit);
				font-size: 1rem;
				font-weight: 800;
				letter-spacing: -0.01em;
				white-space: nowrap;
				overflow: hidden;
				text-overflow: ellipsis;
			}
			.icon-button {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				width: 2rem;
				height: 2rem;
				padding: 0;
				border: 0;
				border-radius: 0.5rem;
				background: transparent;
				color: var(--chat-muted, inherit);
				cursor: pointer;
				transition: background-color 0.12s ease, color 0.12s ease;
			}
			.icon-button nb-icon {
				font-size: 1rem;
			}
			.icon-button:hover,
			.icon-button:focus-visible {
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
				color: var(--chat-text, inherit);
			}
			/* The settings dropdown. It renders in the overlay, outside the page, so it reads the theme's own colours
			   (the page's --chat-* ones are not defined there); the rows match the top bar's dropdowns. */
			.preferences {
				display: flex;
				flex-direction: column;
				box-sizing: border-box;
				width: 280px;
				max-width: calc(100vw - 32px);
				padding: 0;
			}
			/* Every text of the panel starts on one edge, 16px in: the title, each setting (8px inset + 8px padding,
			   so the hover tint stays inside the panel's corners) and the test sound. */
			.preferences-head {
				display: flex;
				flex-direction: column;
				gap: 2px;
				padding: 12px 16px 8px;
			}
			.preferences-title {
				font-size: 13px;
				font-weight: 600;
				line-height: 18px;
				color: var(--gauzy-text-color-1);
			}
			.preferences-note {
				font-size: 11px;
				line-height: 14px;
				color: var(--gauzy-text-color-2);
			}
			.preference {
				display: block;
				margin: 0 8px;
				padding: 8px;
				border-radius: calc(var(--border-radius) * 0.75);
			}
			.preference:hover {
				background: var(--gauzy-hover-tint);
			}
			/* The name and its line on the left, the switch on the right, centred on the two lines. */
			.preferences ::ng-deep nb-toggle.preference .toggle-label {
				display: flex;
				flex-direction: row-reverse;
				align-items: center;
				justify-content: space-between;
				gap: 12px;
				width: 100%;
				margin: 0;
				cursor: pointer;
			}
			.preferences ::ng-deep nb-toggle.preference .toggle {
				flex: 0 0 auto;
				margin: 0;
			}
			/* Nebular sets the text in from the switch; here the text leads the row, so that gap goes. */
			.preferences ::ng-deep nb-toggle.preference .toggle-label .text {
				display: flex;
				flex: 1 1 auto;
				flex-direction: column;
				gap: 2px;
				min-width: 0;
				margin: 0;
				padding: 0;
			}
			.preference-label {
				font-size: 12px;
				font-weight: 600;
				line-height: 16px;
				color: var(--gauzy-text-color-1);
			}
			.preference-hint {
				font-size: 11px;
				font-weight: 400;
				line-height: 14px;
				color: var(--gauzy-text-color-2);
			}
			/* Which sound plays: right under "Message sound", on the same edges as the rows. */
			.preference-tone {
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 12px;
				margin: 0 8px 4px;
				padding: 0 8px 8px;
			}
			/* While the sound is off the pick still holds (and still plays to try it), it only reads as resting. */
			.preference-tone.off {
				opacity: 0.6;
			}
			.preference-tone-label {
				font-size: 12px;
				line-height: 16px;
				color: var(--gauzy-text-color-2);
			}
			/* The current sound, as a compact field: its name and a caret that turns while the list is open. */
			.tone-trigger {
				display: inline-flex;
				flex: 0 0 auto;
				align-items: center;
				justify-content: space-between;
				gap: 8px;
				box-sizing: border-box;
				width: 120px;
				height: 28px;
				padding: 0 6px 0 10px;
				border: 1px solid var(--border-basic-color-3);
				border-radius: calc(var(--border-radius) * 0.75);
				background: var(--background-basic-color-1);
				color: var(--gauzy-text-color-1);
				font: inherit;
				font-size: 12px;
				cursor: pointer;
				transition: border-color 0.12s ease;
			}
			.tone-trigger:hover,
			.tone-trigger[aria-expanded='true'] {
				border-color: var(--border-basic-color-4, var(--gauzy-text-color-2));
			}
			.tone-trigger:focus-visible,
			.tone-option:focus-visible {
				outline: 2px solid var(--color-primary-default);
				outline-offset: -2px;
			}
			.tone-caret {
				font-size: 14px;
				color: var(--gauzy-text-color-2);
				transition: transform 0.15s ease;
			}
			.tone-caret.open {
				transform: rotate(180deg);
			}
			/* The sounds, inside the panel under the field, framed as one small group. */
			.tone-list {
				display: flex;
				flex-direction: column;
				margin: 0 16px 8px;
				padding: 4px;
				border: 1px solid var(--border-basic-color-3);
				border-radius: calc(var(--border-radius) * 0.75);
				background: var(--background-basic-color-1);
			}
			.tone-option {
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 8px;
				height: 28px;
				padding: 0 8px;
				border: 0;
				border-radius: calc(var(--border-radius) * 0.5);
				background: none;
				color: var(--gauzy-text-color-1);
				font: inherit;
				font-size: 12px;
				text-align: left;
				cursor: pointer;
			}
			.tone-option:hover {
				background: var(--gauzy-hover-tint);
			}
			.tone-option.picked {
				font-weight: 600;
			}
			.tone-option nb-icon {
				font-size: 14px;
				color: var(--color-primary-default);
			}
			.preferences-test {
				display: flex;
				align-items: center;
				gap: 8px;
				margin: 8px 0 0;
				padding: 10px 16px;
				border: 0;
				border-top: 1px solid var(--border-basic-color-3);
				background: none;
				color: var(--color-primary-default);
				font: inherit;
				font-size: 12px;
				font-weight: 600;
				text-align: left;
				cursor: pointer;
			}
			.preferences-test nb-icon {
				font-size: 14px;
			}
			.preferences-test:hover,
			.preferences-test:focus-visible {
				background: var(--gauzy-hover-tint);
			}
			/* The panel's bottom corners round the test sound's hover tint too. */
			.preferences-test {
				border-radius: 0 0 var(--border-radius) var(--border-radius);
			}
			.jump {
				display: flex;
				align-items: center;
				gap: 0.5rem;
				height: 2rem;
				margin: 0.75rem 0.75rem 0.5rem;
				padding: 0 0.375rem 0 0.5rem;
				border: 1px solid var(--chat-border, rgba(127, 127, 127, 0.2));
				border-radius: 0.5rem;
				background: var(--chat-bg, transparent);
				color: var(--chat-muted, inherit);
				cursor: text;
				transition: border-color 0.12s ease, box-shadow 0.12s ease;
				flex: 0 0 auto;
			}
			.jump:hover {
				border-color: var(--chat-border-strong, rgba(127, 127, 127, 0.35));
			}
			.jump:focus-within {
				border-color: var(--chat-accent, #3366ff);
				box-shadow: 0 0 0 3px var(--chat-accent-soft, rgba(51, 102, 255, 0.15));
			}
			.jump > nb-icon {
				width: 1.25rem;
				font-size: 0.875rem;
				flex: 0 0 auto;
			}
			/* The app styles every text input (border, fill, padding, focus ring): none of that belongs inside the box. */
			.jump input,
			.jump input:hover,
			.jump input:focus {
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
				color: var(--chat-text, inherit);
				font: inherit;
				font-size: 0.8125rem;
			}
			.jump input::placeholder {
				color: var(--chat-muted, inherit);
				opacity: 1;
			}
			.jump kbd {
				flex: 0 0 auto;
				padding: 0.125rem 0.375rem;
				border: 1px solid var(--chat-border, rgba(127, 127, 127, 0.25));
				border-radius: 0.3125rem;
				background: var(--chat-elevated, rgba(127, 127, 127, 0.1));
				box-shadow: none;
				color: var(--chat-muted, inherit);
				font-family: inherit;
				font-size: 0.625rem;
				font-weight: 600;
				line-height: 0.875rem;
				white-space: nowrap;
			}
			.clear {
				display: inline-flex;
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
			.clear:hover {
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
				color: var(--chat-text, inherit);
			}
			.scroll {
				flex: 1 1 auto;
				min-height: 0;
				overflow-y: auto;
				overflow-x: hidden;
				padding: 0.25rem 0.75rem 1rem;
				scrollbar-width: thin;
			}
			.views {
				display: flex;
				flex-direction: column;
				gap: 0.125rem;
				padding-bottom: 0.75rem;
				border-bottom: 1px solid var(--chat-border, rgba(127, 127, 127, 0.2));
			}
			.section {
				display: flex;
				flex-direction: column;
				gap: 0.125rem;
				margin-top: 1rem;
			}
			.section-header {
				display: flex;
				align-items: center;
				gap: 0.25rem;
				margin-bottom: 0.125rem;
			}
			.section-toggle {
				flex: 1 1 auto;
				display: inline-flex;
				align-items: center;
				gap: 0.5rem;
				min-width: 0;
				height: 1.625rem;
				padding: 0 0.5rem;
				border: 0;
				border-radius: 0.375rem;
				background: transparent;
				color: var(--chat-muted, inherit);
				font: inherit;
				font-size: 0.75rem;
				font-weight: 700;
				text-align: left;
				cursor: pointer;
				transition: background-color 0.1s ease, color 0.1s ease;
			}
			.section-toggle span {
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			/* A collapsed section's unread count, at the end of its header. */
			.section-toggle .section-count {
				flex: 0 0 auto;
				margin-left: auto;
				overflow: visible;
			}
			.section-toggle:hover,
			.section-toggle:focus-visible {
				color: var(--chat-text, inherit);
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
			}
			.caret {
				width: 1.25rem;
				font-size: 0.75rem;
				flex: 0 0 auto;
				transition: transform 0.15s ease;
			}
			.caret.collapsed {
				transform: rotate(-90deg);
			}
			.section-add {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				width: 1.75rem;
				height: 1.75rem;
				flex: 0 0 auto;
				padding: 0;
				border: 0;
				border-radius: 0.375rem;
				background: transparent;
				color: var(--chat-muted, inherit);
				cursor: pointer;
				opacity: 0;
				transition: opacity 0.12s ease, background-color 0.1s ease;
			}
			.section-add nb-icon {
				font-size: 1rem;
			}
			.section-header:hover .section-add,
			.section-add:focus-visible {
				opacity: 1;
			}
			.section-add:hover {
				color: var(--chat-text, inherit);
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
			}
			.results-title {
				margin: 0.25rem 0.5rem 0.375rem;
				color: var(--chat-muted, inherit);
				font-size: 0.75rem;
				font-weight: 700;
			}
			/*
			 * One line, always: the app's global Bootstrap \`.row\` (its grid) sets \`flex-wrap: wrap\` and -15px side margins,
			 * which put a long title (a group's names) on a line of its own under the icon, outside the row.
			 */
			.row {
				display: flex;
				flex-wrap: nowrap;
				align-items: center;
				gap: 0.5rem;
				box-sizing: border-box;
				width: 100%;
				height: 1.875rem;
				margin: 0;
				padding: 0 0.5rem;
				border: 0;
				border-radius: 0.375rem;
				background: transparent;
				color: var(--chat-muted, inherit);
				font: inherit;
				font-size: 0.8125rem;
				line-height: 1;
				text-align: left;
				text-decoration: none;
				cursor: pointer;
				transition: background-color 0.1s ease, color 0.1s ease;
			}
			.row.unread {
				color: var(--chat-text, inherit);
			}
			.row.unread .title {
				font-weight: 700;
			}
			.row.muted {
				opacity: 0.55;
			}
			/* The open row carries the same soft tint as a hovered one, so the selection and the pointer read the same. */
			.row.active,
			.row:hover,
			.row:focus-visible,
			a.row.active:hover,
			a.row:hover,
			a.row:focus-visible {
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
				color: var(--chat-text, inherit);
				text-decoration: none;
				opacity: 1;
				outline: none;
			}
			.row.active .title {
				font-weight: 700;
			}
			/* A conversation's row and its menu button, which lies over the row's end (a button cannot go inside the link). */
			.row-host {
				position: relative;
			}
			.row-host:hover .row {
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
				color: var(--chat-text, inherit);
				opacity: 1;
			}
			/* The count and the muted bell make room for the button while it shows. */
			.row-host:hover .row.has-menu,
			.row.has-menu:focus-visible,
			.row-host:has(.row-more:focus-visible, .row-more.open) .row.has-menu {
				padding-right: 2rem;
			}
			.row-more {
				position: absolute;
				top: 0.1875rem;
				right: 0.25rem;
				display: inline-flex;
				align-items: center;
				justify-content: center;
				width: 1.5rem;
				height: 1.5rem;
				padding: 0;
				border: 0;
				border-radius: 0.375rem;
				background: transparent;
				color: var(--chat-muted, inherit);
				cursor: pointer;
				opacity: 0;
				transition: opacity 0.12s ease, background-color 0.1s ease;
			}
			.row-more nb-icon {
				font-size: 1rem;
			}
			.row-host:hover .row-more,
			.row.has-menu:focus-visible ~ .row-more,
			.row-more:focus-visible,
			.row-more.open {
				opacity: 1;
			}
			.row-more:hover,
			.row-more.open {
				background: var(--chat-active-tint, rgba(127, 127, 127, 0.25));
				color: var(--chat-text, inherit);
			}
			.row-more:focus-visible,
			.row-menu-item:focus-visible {
				outline: 2px solid var(--chat-accent, #3366ff);
				outline-offset: -2px;
			}
			/* No pointer to hover with (a phone): the button always shows. */
			@media (hover: none) {
				.row.has-menu {
					padding-right: 2rem;
				}
				.row-more {
					opacity: 1;
				}
			}
			/* The menu hangs under its row, inside the list, and scrolls with it. */
			.row-menu {
				position: absolute;
				top: calc(100% + 0.125rem);
				right: 0;
				z-index: 5;
				display: flex;
				flex-direction: column;
				box-sizing: border-box;
				width: 12rem;
				max-width: 100%;
				padding: 0.25rem;
				border: 1px solid var(--chat-border, rgba(127, 127, 127, 0.25));
				border-radius: 0.5rem;
				background: var(--chat-raised, #fff);
				box-shadow: 0 0.5rem 1.5rem rgba(0, 0, 0, 0.18);
			}
			.row-menu-title {
				padding: 0.25rem 0.5rem;
				color: var(--chat-muted, inherit);
				font-size: 0.75rem;
				font-weight: 600;
				line-height: 1rem;
			}
			.row-menu-item {
				display: flex;
				align-items: center;
				gap: 0.5rem;
				height: 2rem;
				padding: 0 0.5rem;
				border: 0;
				border-radius: 0.25rem;
				background: transparent;
				color: var(--chat-text, inherit);
				font: inherit;
				font-size: 0.8125rem;
				text-align: left;
				cursor: pointer;
			}
			.row-menu-item span {
				flex: 1 1 auto;
			}
			.row-menu-item nb-icon {
				color: var(--chat-muted, inherit);
				font-size: 1rem;
			}
			.row-menu-item:hover,
			.row-menu-item:focus-visible {
				background: var(--chat-hover, rgba(127, 127, 127, 0.12));
			}
			/* The message search for what was typed, under the conversations found. */
			.search-for {
				margin-top: 0.5rem;
			}
			.row-icon {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				width: 1.25rem;
				height: 1.25rem;
				flex: 0 0 auto;
			}
			.row-icon nb-icon {
				font-size: 1rem;
			}
			.add-icon {
				border-radius: 0.3125rem;
				background: var(--chat-elevated, rgba(127, 127, 127, 0.15));
			}
			/* A group's tile: the count of its people, in the place and the size of a direct row's avatar. */
			.group-count {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				width: 1.25rem;
				height: 1.25rem;
				border-radius: 0.25rem;
				background: var(--chat-elevated, rgba(127, 127, 127, 0.18));
				color: var(--chat-text-soft, inherit);
				font-size: 0.625rem;
				font-weight: 700;
				line-height: 1;
				font-variant-numeric: tabular-nums;
			}
			.add-icon nb-icon {
				font-size: 0.75rem;
			}
			.title {
				flex: 1 1 auto;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
				line-height: 1.25rem;
			}
			.muted-icon {
				font-size: 0.75rem;
				flex: 0 0 auto;
			}
			.count {
				flex: 0 0 auto;
				min-width: 1.25rem;
				height: 1.125rem;
				padding: 0 0.375rem;
				border-radius: 999px;
				background: var(--chat-active-tint, rgba(127, 127, 127, 0.25));
				color: var(--chat-text, inherit);
				font-size: 0.625rem;
				font-weight: 700;
				line-height: 1.125rem;
				text-align: center;
			}
			.count.mention {
				background: var(--chat-danger, #e4493f);
				color: #fff;
			}
			.empty {
				margin: 0;
				padding: 0.375rem 0.5rem 0.375rem 2.25rem;
				color: var(--chat-muted, inherit);
				font-size: 0.75rem;
				line-height: 1.25rem;
			}
		`
	]
})
export class ConversationListComponent {
	private readonly router = inject(Router);
	private readonly api = inject(ChatUiService);
	private readonly toastr = inject(ToastrService);
	private readonly translate = inject(TranslateService);
	private readonly destroyRef = inject(DestroyRef);
	private readonly injector = inject(Injector);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	/** The settings dropdown of the header (the gear): sound, flash and counts for new messages, and a test sound. */
	protected readonly preferences = inject(ChatPreferencesService);
	protected readonly sound = inject(ChatSoundService);
	/**
	 * Whether the dropdown is open. Its button has a plain `title` rather than `nbTooltip`: the tooltip and the popover
	 * would share one overlay handler on the same element, and the tooltip's would take over, so a click opened nothing.
	 */
	protected readonly preferencesOpen = signal(false);
	/** The sounds a new message can make, for the settings' picker. */
	protected readonly tones = CHAT_TONES;

	/** Whether the list of sounds is open in the settings panel. */
	protected readonly toneListOpen = signal(false);
	/**
	 * The sound that has the keyboard focus in the open list, apart from the picked one: the list's one Tab stop moves
	 * with it (roving tabindex), so Shift+Tab leaves the list from wherever the arrows went. Null while the list is shut.
	 */
	protected readonly focusedTone = signal<ChatTone | null>(null);

	protected toneKey(tone: ChatTone): string {
		return `CHAT.LIST.PREFERENCES.TONES.${tone.toUpperCase()}`;
	}

	/** Opens or folds the list of sounds; opened, the focus goes to the picked sound, as a list box asks. */
	protected toggleToneList(trigger: HTMLElement): void {
		const open = !this.toneListOpen();
		this.toneListOpen.set(open);
		if (open) this.focusPickedTone(trigger);
		else this.focusedTone.set(null);
	}

	/** On the field: the arrows open the list (focus on the picked sound) as well as a click does. */
	protected onToneTriggerKey(event: KeyboardEvent, trigger: HTMLElement): void {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		if (!this.toneListOpen()) this.toneListOpen.set(true);
		this.focusPickedTone(trigger);
	}

	/**
	 * In the list: the arrows move between the sounds (round at the ends), Home and End go to the first and last, Escape
	 * folds the list and gives the focus back to the field without closing the settings. Enter and Space pick, as on
	 * any button.
	 */
	protected onToneListKey(event: KeyboardEvent, trigger: HTMLElement): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.toneListOpen.set(false);
			this.focusedTone.set(null);
			trigger.focus();
			return;
		}
		this.moveFocus(event, '.tone-option');
	}

	/** The arrows move the focus between the options of a list (round at the ends), Home and End to its first and last. */
	private moveFocus(event: KeyboardEvent, optionSelector: string): void {
		const options = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(optionSelector));
		if (!options.length) return;
		const index = options.indexOf(document.activeElement as HTMLElement);
		let next: HTMLElement | undefined;
		switch (event.key) {
			case 'ArrowDown':
				next = options[(index + 1) % options.length];
				break;
			case 'ArrowUp':
				next = options[(index - 1 + options.length) % options.length];
				break;
			case 'Home':
				next = options[0];
				break;
			case 'End':
				next = options[options.length - 1];
				break;
			default:
				return;
		}
		event.preventDefault();
		next?.focus();
	}

	/** Keeps the sound just picked, plays it once so the person hears what they chose, folds the list, and gives the focus back to the field. */
	protected pickTone(tone: ChatTone, trigger?: HTMLElement): void {
		if (!isChatTone(tone)) return;
		this.preferences.setTone(tone);
		this.sound.preview(tone);
		this.toneListOpen.set(false);
		this.focusedTone.set(null);
		trigger?.focus();
	}

	/** Focuses the picked sound once the list is drawn (it is not there yet in the same turn as opening it). */
	private focusPickedTone(trigger: HTMLElement): void {
		setTimeout(() => {
			const list = trigger.closest('.preferences')?.querySelector('.tone-list');
			(list?.querySelector<HTMLElement>('.tone-option.picked') ?? list?.querySelector<HTMLElement>('.tone-option'))?.focus();
		});
	}

	/** The settings panel opened or closed; it always opens with the list of sounds folded. */
	protected onPreferencesShown(isShown: boolean): void {
		this.preferencesOpen.set(isShown);
		if (!isShown) {
			this.toneListOpen.set(false);
			this.focusedTone.set(null);
		}
	}

	readonly conversations = input.required<readonly IChatConversationWithState[]>();
	readonly categories = input<readonly IChatCategory[]>([]);
	readonly people = input.required<ChatPeople>();
	readonly meEmployeeId = input<string | null>(null);
	readonly activeId = input<string | null>(null);
	readonly view = input<ChatListView>('conversation');
	readonly threadCount = input(0);
	readonly untitled = input('Conversation');
	/** `CHAT_MANAGE`: offers the categories of the channels to manage. */
	readonly canManageCategories = input(false);

	readonly newChannel = output<void>();
	readonly newDirect = output<void>();
	readonly browse = output<void>();
	readonly manageCategories = output<void>();
	/** My state in a conversation changed from its row (its notification level). */
	readonly stateChanged = output<{ conversationId: string; state: IChatMemberState }>();

	private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');

	protected readonly unreadsLink = `${CHAT_LINK}/${CHAT_UNREADS_PATH}`;
	protected readonly threadsLink = `${CHAT_LINK}/${CHAT_THREADS_PATH}`;
	protected readonly searchLink = `${CHAT_LINK}/${CHAT_SEARCH_PATH}`;
	protected readonly privateVisibility = ChatVisibilityEnum.PRIVATE;
	protected readonly mutedLevel = ChatNotifyLevelEnum.MUTED;
	protected readonly allLevel = ChatNotifyLevelEnum.ALL;
	protected readonly notifyLevels = CHAT_NOTIFY_LEVELS;
	/** The row whose menu is open: its section and conversation (a favourite direct message has a row in two sections). */
	protected readonly rowMenu = signal<string | null>(null);
	/** The button of the open menu, which gets the focus back. */
	private rowMenuTrigger: HTMLElement | null = null;
	protected readonly shortcut = isApplePlatform() ? '⌘K' : 'Ctrl K';

	protected readonly query = signal('');
	private readonly collapsed = signal<ReadonlySet<string>>(readCollapsed());

	protected readonly unreadCount = computed(() => this.conversations().filter(isUnread).length);
	protected readonly favorites = computed(() => this.conversations().filter((conversation) => conversation.state?.isFavorite));
	protected readonly channels = computed(() =>
		this.conversations().filter((conversation) => conversation.kind === ChatConversationKindEnum.CHANNEL && !conversation.state?.isFavorite)
	);
	/**
	 * Every direct and group conversation, favourites included: Favourites is a shortcut list on top, so a person
	 * added to it stays in Direct messages too. (A favourite channel moves to Favourites.) A direct conversation nobody
	 * has written in yet is left out: opening a conversation with someone does not list them until a message is sent.
	 * A group is listed as soon as it exists, as before (someone added me to it, or I made it in "New message").
	 */
	protected readonly direct = computed(() =>
		this.conversations().filter(
			(conversation) =>
				conversation.kind !== ChatConversationKindEnum.CHANNEL &&
				(conversation.kind !== ChatConversationKindEnum.DIRECT || hasMessages(conversation))
		)
	);

	/** The channels under their category (in category order), the uncategorized ones first. */
	protected readonly channelGroups = computed(() => {
		const channels = this.channels();
		if (channels.length === 0) return [];
		// The order the categories dialog shows and moves them in.
		const categories = sortCategories(this.categories());
		const groups: { key: string; name: string | null; conversations: IChatConversationWithState[] }[] = [];
		const uncategorized = channels.filter((conversation) => !conversation.categoryId);
		if (uncategorized.length > 0) groups.push({ key: 'none', name: null, conversations: uncategorized });
		for (const category of categories) {
			const members = channels.filter((conversation) => String(conversation.categoryId) === String(category.id));
			if (members.length > 0) groups.push({ key: String(category.id), name: category.name, conversations: members });
		}
		const known = new Set(categories.map((category) => String(category.id)));
		const orphans = channels.filter((conversation) => conversation.categoryId && !known.has(String(conversation.categoryId)));
		if (orphans.length > 0) {
			const first = groups.find((group) => group.key === 'none');
			if (first) first.conversations.push(...orphans);
			else groups.push({ key: 'none', name: null, conversations: orphans });
		}
		return groups;
	});

	/** The sidebar's sections in order: favourites (when any), the channel groups (always one), the direct messages. */
	protected readonly sections = computed<ChatListSection[]>(() => {
		const sections: ChatListSection[] = [];
		if (this.favorites().length > 0) {
			sections.push({ key: 'favorites', name: null, labelKey: 'CHAT.LIST.FAVORITES', add: null, conversations: this.favorites() });
		}
		const groups = this.channelGroups();
		if (groups.length === 0) {
			sections.push({ key: 'channels', name: null, labelKey: 'CHAT.LIST.CHANNELS', add: 'channel', conversations: [] });
		}
		for (const group of groups) {
			const key = group.key === 'none' ? 'channels' : `category:${group.key}`;
			sections.push({ key, name: group.name, labelKey: 'CHAT.LIST.CHANNELS', add: group.key === 'none' ? 'channel' : null, conversations: group.conversations });
		}
		sections.push({ key: 'direct', name: null, labelKey: 'CHAT.LIST.DIRECT', add: 'direct', conversations: this.direct() });
		return sections;
	});

	/** The channel section that ends with "Browse channels" (the last one of channels). */
	protected readonly lastChannelSection = computed(() => {
		const channelSections = this.sections().filter((section) => section.key === 'channels' || section.key.startsWith('category:'));
		return channelSections[channelSections.length - 1]?.key ?? 'channels';
	});

	/** The conversations whose title holds the query, unread ones first. */
	protected readonly matches = computed(() => {
		const query = this.query().trim().toLowerCase().replace(/^[#@]/, '');
		if (!query) return [];
		return this.conversations()
			.filter((conversation) => this.title(conversation).toLowerCase().replace(/^#/, '').includes(query))
			.sort((a, b) => Number(isUnread(b)) - Number(isUnread(a)));
	});

	/**
	 * Every conversation the sidebar shows, top to bottom (what Alt+↑ / Alt+↓ walks through), each once: a favourite
	 * direct message shows in two sections but is one stop.
	 */
	private readonly visibleOrder = computed(() => {
		if (this.query()) return this.matches();
		const seen = new Set<string>();
		return this.sections()
			.flatMap((section) => this.shown(section))
			.filter((conversation) => {
				const id = String(conversation.id);
				if (seen.has(id)) return false;
				seen.add(id);
				return true;
			});
	});

	protected unread = isUnread;

	protected isCollapsed(key: string): boolean {
		return this.collapsed().has(key);
	}

	protected toggle(key: string): void {
		const next = new Set(this.collapsed());
		if (next.has(key)) next.delete(key);
		else next.add(key);
		this.collapsed.set(next);
		writeCollapsed(next);
	}

	/** A section's rows: all of them, or none while it is collapsed (its header counts the unread ones instead). */
	protected shown(section: ChatListSection): IChatConversationWithState[] {
		return this.isCollapsed(section.key) ? [] : section.conversations;
	}

	/** The unread conversations of a section, which its header shows while the section is collapsed. */
	protected unreadIn(section: ChatListSection): number {
		return section.conversations.filter(isUnread).length;
	}

	protected title(conversation: IChatConversationWithState): string {
		return conversationTitle(conversation, this.people().byEmployee, this.meEmployeeId(), this.untitled());
	}

	/**
	 * The title a row shows: a channel's without its `#` (the row draws the `#` or lock icon itself), a group's people
	 * by first name (more of them fit; the row's tooltip has the full names).
	 */
	protected rowTitle(conversation: IChatConversationWithState): string {
		if (conversation.kind === ChatConversationKindEnum.GROUP) {
			return groupShortTitle(conversation, this.people().byEmployee, this.meEmployeeId()) ?? this.title(conversation);
		}
		const title = this.title(conversation);
		return conversation.kind === ChatConversationKindEnum.CHANNEL ? title.replace(/^#/, '') : title;
	}

	/** How many people a direct or group conversation holds besides me (a group row shows it). */
	protected othersOf(conversation: IChatConversationWithState): number {
		// `members` is a summary of the first few (a group holds up to 50): the count is the whole one, less me.
		if (typeof conversation.memberCount === 'number' && conversation.memberCount > 0) return conversation.memberCount - 1;
		return otherMemberCount(conversation, this.meEmployeeId());
	}

	protected personOf(conversation: IChatConversationWithState): ChatPerson | null {
		return conversationPerson(conversation, this.people().byEmployee, this.meEmployeeId());
	}

	protected link(id: string): string {
		return `${CHAT_LINK}/${encodeURIComponent(id)}`;
	}

	// ---------------------------------------------------------------- the row menu

	/** Opens a row's menu, with the focus on the level in use, or closes it. */
	protected toggleRowMenu(key: string, trigger: HTMLElement): void {
		if (this.rowMenu() === key) return this.closeRowMenu();
		this.rowMenu.set(key);
		this.rowMenuTrigger = trigger;
		afterNextRender(
			() => {
				const menu = this.host.nativeElement.querySelector<HTMLElement>('.row-menu');
				menu?.scrollIntoView?.({ block: 'nearest' });
				menu?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
			},
			{ injector: this.injector }
		);
	}

	/** Closes the row menu; the focus goes back to its button (not when the person clicked elsewhere). */
	private closeRowMenu(focusTrigger = true): void {
		this.rowMenu.set(null);
		if (focusTrigger) this.rowMenuTrigger?.focus();
		this.rowMenuTrigger = null;
	}

	/** The arrows move between the levels; Escape and Tab close the menu (Tab goes on from its button). */
	protected onRowMenuKey(event: KeyboardEvent): void {
		if (event.key === 'Tab') return this.closeRowMenu();
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			return this.closeRowMenu();
		}
		this.moveFocus(event, '.row-menu-item');
	}

	/** A click elsewhere closes the row menu. */
	protected onDocumentClick(event: Event): void {
		if (this.rowMenu() === null || (event.target as Element | null)?.closest?.('.row-menu, .row-more')) return;
		this.closeRowMenu(false);
	}

	/** Writes my notification level for a conversation, as its header does; the page puts the new state in the list. */
	protected setNotifyLevel(conversation: IChatConversationWithState, notifyLevel: ChatNotifyLevelEnum): void {
		this.closeRowMenu();
		if (conversation.state?.notifyLevel === notifyLevel) return;
		const conversationId = String(conversation.id);
		this.api
			.setState(conversationId, { notifyLevel })
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: ({ state }) => this.stateChanged.emit({ conversationId, state }),
				error: (error) => this.toastr.danger(apiErrorMessage(error) ?? this.translate.instant('CHAT.DIALOG.FAILED'))
			});
	}

	protected asInput(event: Event): HTMLInputElement {
		return event.target as HTMLInputElement;
	}

	protected clearSearch(): void {
		this.query.set('');
	}

	protected onSearchKey(event: KeyboardEvent): void {
		// The Enter that confirms an IME composition (Japanese, Chinese, Korean input) is not a jump.
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			if (this.query()) this.clearSearch();
			else this.search()?.nativeElement.blur();
			return;
		}
		if (event.key === 'Enter') {
			const first = this.matches()[0];
			if (!first) return;
			event.preventDefault();
			this.clearSearch();
			this.search()?.nativeElement.blur();
			void this.router.navigateByUrl(this.link(String(first.id)));
		}
	}

	/**
	 * Ctrl/⌘+K focuses the filter; Alt+↑ / Alt+↓ opens the previous / next conversation of the sidebar. A key another
	 * handler already took (a text box, a menu) is left alone.
	 */
	protected onDocumentKey(event: KeyboardEvent): void {
		if (event.defaultPrevented) return;
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			const input = this.search()?.nativeElement;
			input?.focus();
			input?.select();
			return;
		}
		if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
			// In a text box Alt+↑/↓ moves the caret (and leaving would drop a draft): only the "Jump to" box keeps the shortcut.
			if (isEditable(event.target) && event.target !== this.search()?.nativeElement) return;
			const order = this.visibleOrder();
			if (order.length === 0) return;
			event.preventDefault();
			const at = order.findIndex((conversation) => conversation.id === this.activeId());
			const step = event.key === 'ArrowUp' ? -1 : 1;
			const next = at < 0 ? (step > 0 ? 0 : order.length - 1) : (at + step + order.length) % order.length;
			void this.router.navigateByUrl(this.link(String(order[next].id)));
		}
	}
}
