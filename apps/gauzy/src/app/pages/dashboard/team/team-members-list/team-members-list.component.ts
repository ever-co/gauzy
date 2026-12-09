import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { IMemberWorked, formatDuration, formatPercent } from '../team-dashboard.utils';

/**
 * The people behind the "Active members" tile of the Teams dashboard: each
 * member with the time they tracked on the selected day across their teams,
 * longest first, then those who tracked none. A member opens their profile,
 * for those allowed to see it. Rendered inside an `nbPopover` opened from the
 * tile's View button, on the projects list's sheet, with
 * `nbPopoverClass="gz-projects-popover"`.
 */
@Component({
	selector: 'gauzy-team-members-list',
	templateUrl: './team-members-list.component.html',
	styleUrls: ['../team-projects-list/team-projects-list.component.scss', './team-members-list.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class TeamMembersListComponent {
	@Input() public members: IMemberWorked[] = [];
	/** How tall the list may grow where it opened (see `fitListPopover`); it scrolls inside. */
	@Input() public maxHeight = 352;
	/** How wide it may grow where it opened: the room left of the button, at most 20rem. */
	@Input() public maxWidth = 320;

	protected readonly formatDuration = formatDuration;
	protected readonly formatPercent = formatPercent;
}
