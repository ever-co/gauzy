import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	inject,
	Input,
	OnChanges,
	OnDestroy,
	type SimpleChanges,
	ViewChild
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { NbPopoverDirective, NbPopoverModule } from '@nebular/theme';
import * as moment from 'moment';
import { ID, IEmployee, IOrganizationTeam, ITimeLog, PermissionsEnum } from '@gauzy/contracts';
import { toUtcOffset } from '@gauzy/ui-core/common';
import { OrganizationTeamsService, Store, TimesheetService } from '@gauzy/ui-core/core';
import { TimeZoneService } from '@gauzy/ui-core/shared';
import { PersonCardKeyboard, personCardId } from '../../dashboard/team/person-card-keyboard';
import { TeamPersonCardComponent } from '../../dashboard/team/team-person-card/team-person-card.component';
import { ITeamPerson } from '../../dashboard/team/team-dashboard.utils';
import { goalLeadPerson, IGoalLeadReads, managesInTeams } from './goal-lead-person';

/** How long a lead's day stays as read before another hover reads it again, in milliseconds. */
const FRESH_FOR = 60_000;

/** The format the time-log read takes its range in. */
const RANGE_FORMAT = 'YYYY-MM-DD HH:mm:ss';

/**
 * An objective's lead: the projected name, with the Teams dashboard's member card on hover or focus.
 *
 * The lead's day and team are read as the objective opens, and the card opens once they are: it is placed for its
 * full height, rather than growing past the edge of the screen or jumping to another side of the name.
 */
@Component({
	selector: 'ga-goal-lead',
	templateUrl: './goal-lead.component.html',
	styleUrls: ['./goal-lead.component.scss'],
	standalone: true,
	changeDetection: ChangeDetectionStrategy.Eager,
	imports: [NgTemplateOutlet, NbPopoverModule, TeamPersonCardComponent]
})
export class GoalLeadComponent implements OnChanges, OnDestroy {
	private readonly store = inject(Store);
	private readonly timesheetService = inject(TimesheetService);
	private readonly organizationTeamsService = inject(OrganizationTeamsService);
	private readonly timeZoneService = inject(TimeZoneService);
	private readonly cdr = inject(ChangeDetectorRef);

	@Input() lead: IEmployee;

	@ViewChild(NbPopoverDirective) private readonly popover?: NbPopoverDirective;

	protected person: ITeamPerson | null = null;

	/** The lead's day was read, or could not be: the card has its full height. */
	protected ready = false;
	/** The pointer or focus is on the name: the card is shown as soon as it is ready. */
	protected wanted = false;
	/** The name, where a key asked to go into the card before it was ready. */
	protected pendingTrigger: HTMLElement | null = null;

	/** Keyboard access to the card. */
	protected readonly cardKeyboard = new PersonCardKeyboard();
	protected readonly cardId = personCardId();

	private reads: IGoalLeadReads = { logs: null, teams: [] };
	/** What was last asked for (see `load`), and when. */
	private asked: { key: string; at: number } | null = null;

	ngOnChanges(changes: SimpleChanges): void {
		// The page hands in a fresh object for the same lead after every re-read: what was read of them still holds.
		if (changes['lead']?.previousValue?.id !== this.lead?.id) {
			this.reads = { logs: null, teams: [] };
			this.asked = null;
			this.ready = false;
			this.pendingTrigger = null;
			this.popover?.hide();
		}
		this.buildPerson();
		if (this.person?.canViewDetails && !this.ready) {
			this.load();
		}
	}

	ngOnDestroy(): void {
		// An answer still on its way is dropped, and the key that waited for it.
		this.asked = null;
		this.pendingTrigger = null;
	}

	/**
	 * Enter and Space, a button's own keys, go into the card as Arrow Down does. A key pressed before the card is
	 * ready is kept until it is (see `load`).
	 */
	protected onTriggerKeydown(event: KeyboardEvent, popover: NbPopoverDirective): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			this.enterCard(event.currentTarget as HTMLElement);
			return;
		}
		if (this.ready) {
			this.cardKeyboard.onTriggerKeydown(event, popover, this.cardId);
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			this.pendingTrigger = event.currentTarget as HTMLElement;
		}
	}

	/** Goes into the card through the key the keyboard helper knows. */
	private enterCard(trigger: HTMLElement): void {
		trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }));
	}

	/** Reads the lead's day and teams, unless they were just read. */
	protected async load(): Promise<void> {
		const lead = this.lead;
		const organization = this.store.selectedOrganization;
		if (!lead || !organization) {
			return;
		}
		const { id: organizationId, tenantId } = organization;
		const timeZone = this.timeZoneService.currentTimeZone;
		const day = {
			startDate: toUtcOffset(moment().startOf('day'), timeZone).format(RANGE_FORMAT),
			endDate: toUtcOffset(moment().endOf('day'), timeZone).format(RANGE_FORMAT)
		};
		// A read is reused only for the same lead, organization, time zone and day: another organization picked, the
		// time zone changed or midnight passed reads again, however recent the last read.
		const key = [lead.id, organizationId, tenantId, timeZone, day.startDate].join(' ');
		if (this.asked?.key === key && Date.now() - this.asked.at < FRESH_FOR) {
			return;
		}
		if (this.asked && this.asked.key !== key) {
			// What was read belongs to the old organization, time zone or day: the card waits for the new read rather
			// than show the new organization with the old one's teams and time, as it does for a new lead.
			this.reads = { logs: null, teams: [] };
			this.ready = false;
			this.popover?.hide();
			this.buildPerson();
		}
		const asked = (this.asked = { key, at: Date.now() });
		// Either can fail, or be refused, on its own: the card then leaves that part out.
		const readingTeams = this.readTeams(organizationId, tenantId).catch((): IOrganizationTeam[] => []);
		const readLogs = () =>
			this.readLogs(lead.id, organizationId, tenantId, timeZone, day).catch((): ITimeLog[] | null => null);
		// A caller who may not read the lead's time is answered their own logs instead: that would show the lead as
		// not having worked at all, so the day is left out. Whether they manage the lead takes the teams to tell.
		const readingLogs = this.mayReadTimeOf(lead.id)
			? readLogs()
			: readingTeams.then((teams) => (managesInTeams(teams, this.ownEmployeeId, lead.id) ? readLogs() : null));
		const [logs, teams] = await Promise.all([readingLogs, readingTeams]);
		// Another lead, or a newer read, has taken over.
		if (this.asked !== asked) {
			return;
		}
		this.reads = { logs, teams };
		this.buildPerson();
		const opens = !this.ready && this.wanted;
		const pendingTrigger = this.pendingTrigger;
		this.pendingTrigger = null;
		this.ready = true;
		this.cdr.detectChanges();
		if (pendingTrigger && document.activeElement === pendingTrigger) {
			this.enterCard(pendingTrigger);
		} else if (opens) {
			this.popover?.show();
		}
	}

	/** The signed-in user's own employee, if they have one. */
	private get ownEmployeeId(): ID | undefined {
		return this.store.user?.employee?.id ?? this.store.user?.employeeId;
	}

	private isSelf(leadId: ID): boolean {
		return !!this.ownEmployeeId && this.ownEmployeeId === leadId;
	}

	/** Whether the lead's time may be read whatever their teams: it is one's own, or one may read everyone's. */
	private mayReadTimeOf(leadId: ID): boolean {
		return this.isSelf(leadId) || this.store.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
	}

	private readLogs(
		employeeId: ID,
		organizationId: ID,
		tenantId: ID,
		timeZone: string,
		{ startDate, endDate }: { startDate: string; endDate: string }
	): Promise<ITimeLog[]> {
		return this.timesheetService.getTimeLogs(
			{
				organizationId,
				tenantId,
				employeeIds: [employeeId],
				startDate,
				endDate,
				timeZone
			},
			['project', 'task', 'timeSlots']
		);
	}

	private async readTeams(organizationId: ID, tenantId: ID): Promise<IOrganizationTeam[]> {
		const { items } = await this.organizationTeamsService.getAll(['members', 'members.role'], {
			organizationId,
			tenantId
		});
		return items;
	}

	private buildPerson(): void {
		if (!this.lead) {
			this.person = null;
			return;
		}
		// The Teams dashboard's rules: the card for those who may see every employee, and for oneself.
		const isSelf = this.isSelf(this.lead.id);
		const canViewProfile = this.store.hasPermission(PermissionsEnum.ORG_EMPLOYEES_VIEW);
		this.person = goalLeadPerson(
			this.lead,
			this.reads,
			{
				canViewProfile,
				canViewDetails: canViewProfile || isSelf,
				canMessage:
					!isSelf &&
					this.store.hasPermission(PermissionsEnum.CHAT_VIEW) &&
					this.store.hasPermission(PermissionsEnum.CHAT_SEND)
			},
			this.store.selectedOrganization
		);
	}
}
