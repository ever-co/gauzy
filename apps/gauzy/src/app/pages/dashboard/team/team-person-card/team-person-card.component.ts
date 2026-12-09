import { Component, Input, ChangeDetectionStrategy, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import * as moment from 'moment-timezone';
import { CHAT_DIRECT_WITH_PARAM, CHAT_LINK, ChatAvailabilityService } from '@gauzy/plugin-chat-ui';
import { ImgDirective } from '@gauzy/ui-core/shared';
import { ITeamPerson, activityTone, formatDuration, formatPercent } from '../team-dashboard.utils';

/**
 * A member's hover card on the Teams dashboard, also shown for an objective's lead on the Goals page.
 *
 * Built on the team page's assignee card (`view-team` > Team tasks) — banner,
 * photo with presence, name, about, profile link — and adds what a team lead
 * looks for at a glance: the person's role and team, their local time, and
 * their day so far (time, activity, tasks, share of the working day, and what
 * they are working on). Rendered inside an `nbPopover` with
 * `nbPopoverClass="person-popover"`.
 */
@Component({
	selector: 'gauzy-team-person-card',
	templateUrl: './team-person-card.component.html',
	styleUrls: ['../../../employees/view-employee/view-employee.component.scss', './team-person-card.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: true,
	imports: [AsyncPipe, RouterLink, NbIconModule, TranslatePipe, ImgDirective]
})
export class TeamPersonCardComponent {
	protected readonly formatDuration = formatDuration;
	protected readonly formatPercent = formatPercent;
	protected readonly activityTone = activityTone;

	/**
	 * Whether the API serves the chat to me here (asked once per user and organization, shared app-wide): "Message"
	 * stays hidden where the chat is not loaded or switched off.
	 */
	protected readonly chatAvailable$ = inject(ChatAvailabilityService).available$;
	/** "Message" opens the chat page on my direct conversation with the person (`/pages/chat?with=<employeeId>`). */
	protected readonly chatLink = CHAT_LINK;
	protected chatQueryParams: Record<string, string> = {};

	private _person: ITeamPerson;
	public get person(): ITeamPerson {
		return this._person;
	}
	@Input() public set person(value: ITeamPerson) {
		this._person = value;
		this.localTime = this._localTimeOf(value?.timeZone);
		this.chatQueryParams = value?.employeeId ? { [CHAT_DIRECT_WITH_PARAM]: value.employeeId } : {};
	}

	/** The person's local time, as the employee page shows it; `null` without a known zone. */
	protected localTime: string | null = null;

	private _localTimeOf(zone: string | null | undefined): string | null {
		if (!zone || !moment.tz.zone(zone)) {
			return null;
		}
		return moment().tz(zone).format('LT');
	}
}
