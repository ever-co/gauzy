import {
	Component,
	ElementRef,
	OnChanges,
	OnInit,
	Output,
	EventEmitter,
	Input,
	ViewChild,
	ChangeDetectionStrategy
} from '@angular/core';
import {
	AbstractControl,
	UntypedFormBuilder,
	FormControl,
	FormGroup,
	ValidationErrors,
	ValidatorFn,
	Validators
} from '@angular/forms';
import { NbPopoverDirective, NbSelectComponent } from '@nebular/theme';
import { filter, tap } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	IEmployee,
	IOrganization,
	IImageAsset,
	IOrganizationProject,
	IOrganizationTeam,
	IOrganizationTeamUpdateInput,
	ITag,
	PermissionsEnum
} from '@gauzy/contracts';
import { distinctUntilChange, getPlaceholderProfileImageUrl, isNotEmpty } from '@gauzy/ui-core/common';
import { environment } from '@gauzy/ui-config';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { TEAM_EMOJIS, TEAM_EMOJIS_PER_ROW } from './team-emojis';

/** What only the edit form changes: the API stores all of these on an update, but not on a create. */
type TeamDetails = Pick<
	IOrganizationTeamUpdateInput,
	| 'prefix'
	| 'teamSize'
	| 'color'
	| 'emoji'
	| 'defaultProjectId'
	| 'public'
	| 'shareProfileView'
	| 'requirePlanToTrack'
>;

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A detail as it is saved and compared: text without the spaces around it, and none for an empty one. */
function normalizeDetail(value: unknown): unknown {
	return typeof value === 'string' ? value.trim() || null : value ?? null;
}

/**
 * Accepts a value that matches, or none. A value the team was loaded with (the control still pristine) is left
 * alone, whatever it is: the team's other fields must stay editable.
 */
function matchesWhenChanged(pattern: RegExp): ValidatorFn {
	return ({ pristine, value }: AbstractControl): ValidationErrors | null => {
		const text = (value ?? '').trim();
		return pristine || !text || pattern.test(text) ? null : { pattern: true };
	};
}

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-teams-mutation',
    templateUrl: './teams-mutation.component.html',
    styleUrls: ['./teams-mutation.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class TeamsMutationComponent implements OnChanges, OnInit {
	@Input() employees: IEmployee[] = [];
	@Input() projects: IOrganizationProject[] = [];
	@Input() team?: IOrganizationTeam;
	@Output() canceled = new EventEmitter();
	@Output() addOrEditTeam = new EventEmitter();

	public organization: IOrganization;
	public imageUrl: string;
	/** The emojis the picker offers. */
	public readonly emojis = TEAM_EMOJIS;
	public isEmojisOpen = false;
	@ViewChild('emojiTrigger', { read: NbPopoverDirective }) private readonly emojiPopover: NbPopoverDirective;
	@ViewChild('emojiTrigger', { read: ElementRef }) private readonly emojiTrigger: ElementRef<HTMLElement>;
	/**
	 * nb-select gives its button no name: it is named by the field's label, then by its own text, the choice.
	 */
	@ViewChild('visibilitySelect') set visibilitySelect(select: NbSelectComponent | undefined) {
		const button: HTMLElement | undefined = select?.button?.nativeElement;
		if (button) {
			button.id = 'teamVisibility';
			button.setAttribute('aria-labelledby', 'teamVisibilityLabel teamVisibility');
		}
	}
	/** The projects offered as the team's default one. */
	public defaultProjectOptions: IOrganizationProject[] = [];
	/** The details the team was loaded with, to send only what changed. */
	private loadedDetails: TeamDetails = {};
	/*
	 * Team Mutation Form
	 */
	public form: FormGroup = TeamsMutationComponent.buildForm(this.fb);
	static buildForm(fb: UntypedFormBuilder): FormGroup {
		const form = fb.group({
			name: [null, Validators.required],
			memberIds: [[], Validators.required],
			managerIds: [[]],
			projects: [[]],
			tags: [[]],
			imageUrl: [{ value: null, disabled: true }],
			imageId: [],
			details: fb.group({
				prefix: [null],
				teamSize: [null],
				color: [null, matchesWhenChanged(HEX_COLOR)],
				emoji: [null],
				defaultProjectId: [null],
				public: [false],
				shareProfileView: [true],
				requirePlanToTrack: [false]
			})
		});
		return form;
	}

	constructor(
		private readonly fb: UntypedFormBuilder,
		private readonly store: Store,
		private readonly toastrService: ToastrService
	) {}

	/** The color in the form, when it is one the picker and the swatch can show. */
	get color(): string {
		const color = (this.form.get('details.color').value ?? '').trim();
		return HEX_COLOR.test(color) ? color : '';
	}

	get emoji(): string | null {
		return this.form.get('details.emoji').value || null;
	}

	ngOnChanges(): void {
		this.setDefaultProjectOptions();
	}

	ngOnInit() {
		this.store.selectedOrganization$
			.pipe(
				distinctUntilChange(),
				filter((organization: IOrganization) => !!organization),
				tap((organization: IOrganization) => (this.organization = organization)),
				tap(() => this.patchFormValue()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit(): void {
		this.form
			.get('managerIds')
			.valueChanges.pipe(untilDestroyed(this))
			.subscribe(() => this.requireMembersWithoutManagers());

		// Set the default manager if the user is an employee and does not have the CHANGE_SELECTED_EMPLOYEE permission
		this.setDefaultManagerIfEmployee();
	}

	/** A team needs someone in it: members, unless it has managers. */
	private requireMembersWithoutManagers(): void {
		const members = this.form.get('memberIds');
		members.setValidators(isNotEmpty(this.form.get('managerIds').value) ? null : [Validators.required]);
		members.updateValueAndValidity();
	}

	/**
	 * Automatically sets the current user as a manager of the team they create, if they are an employee
	 * and do NOT have the CHANGE_SELECTED_EMPLOYEE permission.
	 */
	setDefaultManagerIfEmployee(): void {
		// An existing team keeps its managers: the default would replace them all
		if (this.team) {
			return;
		}

		// Exit early if the user can change the selected employee
		if (this.store.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return;
		}

		this.store.user$
			.pipe(
				filter((user) => !!user?.employee),
				tap(({ employee }) => {
					const managers = <FormControl>this.form.get('managerIds');
					if (managers) {
						managers.patchValue([employee.id]);
						managers.updateValueAndValidity();
					}
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Set Form Values based on an existing team.
	 */
	patchFormValue() {
		// Check if there is a valid team
		if (this.team) {
			// Extract employee and manager IDs from the team
			const selectedManagers = [...new Set(this.team.managers.map((manager) => manager.id))];

			const selectedEmployees = [
				...new Set(
					this.team.members
						.filter((member) => !selectedManagers.includes(member.id))
						.map((member) => member.id)
				)
			];

			// Patch form values with team information
			this.form.patchValue({
				name: this.team.name,
				tags: this.team.tags,
				memberIds: selectedEmployees,
				managerIds: selectedManagers,
				imageUrl: this.team.image?.fullUrl,
				imageId: this.team.image?.id,
				projects: this.team.projects.map((project: IOrganizationProject) => project.id)
			});
			this.requireMembersWithoutManagers();

			this.loadedDetails = {
				prefix: this.team.prefix ?? null,
				teamSize: this.team.teamSize ?? null,
				color: this.team.color ?? null,
				emoji: this.team.emoji ?? null,
				defaultProjectId: this.team.defaultProjectId ?? null,
				public: !!this.team.public,
				shareProfileView: this.team.shareProfileView !== false,
				requirePlanToTrack: !!this.team.requirePlanToTrack
			};
			this.form.get('details').patchValue(this.loadedDetails);
		}
	}

	/**
	 * Add or edit teams based on the form values.
	 * Emits an event with the team information.
	 */
	addOrEditTeams() {
		// Check if there is a valid organization
		if (!this.organization) {
			return;
		}

		// Extract organizationId and tenantId from the organization and user store
		const { id: organizationId } = this.organization;
		const { tenantId } = this.store.user;

		const { details, projects, ...value } = this.form.value;

		// Prepare team information and emit the event
		this.addOrEditTeam.emit({
			...value, // Include form values
			...(this.team ? this.changedDetails(details) : {}),
			projects: projects.map((id: string) => this.projects.find((p) => p.id === id)).filter((p) => !!p), // Map project IDs to projects and filter out null values
			organizationId,
			tenantId
		});
	}

	/**
	 * The details that differ from the ones the team was loaded with. The others are left out of the update: a team
	 * with no prefix of its own is loaded with one made from its name, which must not be saved as if it was chosen.
	 */
	private changedDetails(details: TeamDetails): Partial<TeamDetails> {
		const changed = Object.entries(details)
			.map(([key, value]) => [key, normalizeDetail(value)] as const)
			.filter(([key, value]) => value !== normalizeDetail(this.loadedDetails[key as keyof TeamDetails]));
		return Object.fromEntries(changed) as Partial<TeamDetails>;
	}

	/** The organization's projects, and the team's default one when it is no longer among them (archived). */
	private setDefaultProjectOptions(): void {
		const projects = this.projects ?? [];
		const defaultProjectId = this.team?.defaultProjectId;
		const isListed = !defaultProjectId || projects.some(({ id }) => id === defaultProjectId);
		const unlisted = isListed ? undefined : this.team.projects?.find(({ id }) => id === defaultProjectId);

		this.defaultProjectOptions = unlisted ? [unlisted, ...projects] : projects;
	}

	/** Marks the team with an emoji, or with none. */
	pickEmoji(emoji: string | null): void {
		this.form.get('details.emoji').setValue(emoji);
		this.emojiPopover?.hide();
		this.emojiTrigger?.nativeElement.focus();
	}

	/** Opened, the picker takes the focus to the team's emoji, or to its first one. */
	onEmojisToggled(isShown: boolean): void {
		this.isEmojisOpen = isShown;
		if (isShown) {
			setTimeout(() => document.querySelector<HTMLElement>('.team-emoji-popover .emoji-option[tabindex="0"]')?.focus());
		}
	}

	/** Escape closes the picker alone: the dialog closes on the same key, when it comes up. */
	closeEmojis(event: Event): void {
		if (this.isEmojisOpen) {
			event.stopPropagation();
			this.emojiPopover.hide();
			this.emojiTrigger.nativeElement.focus();
		}
	}

	/** The arrows move through the grid. */
	onEmojiKeydown(event: KeyboardEvent): void {
		const steps: Record<string, number> = {
			ArrowLeft: -1,
			ArrowRight: 1,
			ArrowUp: -TEAM_EMOJIS_PER_ROW,
			ArrowDown: TEAM_EMOJIS_PER_ROW
		};
		const step = steps[event.key];
		const options = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.emoji-option'));
		const next = options[options.indexOf(event.target as HTMLElement) + step];
		if (step && next) {
			event.preventDefault();
			next.focus();
		}
	}

	/**
	 * On Picked Color Handler
	 *
	 * @param color
	 */
	onColorPicked(color: string) {
		const control = this.form.get('details.color');
		// The picker also reports the color it opens with: only another one is a change.
		if (color && color.toLowerCase() !== (control.value ?? '').toLowerCase()) {
			control.markAsDirty();
			control.setValue(color);
		}
	}

	/**
	 * On Selected Members Handler
	 *
	 * @param members
	 */
	onMembersSelected(members: string[]) {
		this.form.get('memberIds').setValue(members);
		this.form.get('memberIds').updateValueAndValidity();
	}

	/**
	 * On Selected Managers Handler
	 *
	 * @param managers
	 */
	onManagersSelected(managers: string[]) {
		this.form.get('managerIds').setValue(managers);
		this.form.get('managerIds').updateValueAndValidity();
	}

	/**
	 * On Selected Projects Handler
	 *
	 * @param projects
	 */
	onProjectsSelected(projects: IOrganizationProject[]) {
		this.form.get('projects').setValue(projects);
		this.form.get('projects').updateValueAndValidity();
	}

	cancel() {
		this.canceled.emit();
	}

	/**
	 * On Selected Tags Handler
	 *
	 * @param tags
	 */
	selectedTagsEvent(tags: ITag[]) {
		this.form.get('tags').setValue(tags);
		this.form.get('tags').updateValueAndValidity();
	}

	/**
	 *
	 * @param image
	 */
	updateImageAsset(image: IImageAsset) {
		try {
			if (image && image.id) {
				this.form.get('imageId').setValue(image.id);
				this.form.get('imageUrl').setValue(image.fullUrl);
			} else {
				this.form.get('imageUrl').setValue(getPlaceholderProfileImageUrl(environment.API_BASE_URL));
			}
			this.form.updateValueAndValidity();
		} catch (error) {
			console.log("Error while updating team's avatars");
			this.handleImageUploadError(error);
		}
	}

	/**
	 *
	 * @param error
	 */
	handleImageUploadError(error: any) {
		this.toastrService.danger(error);
	}
}
