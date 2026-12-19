import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { filter } from 'rxjs/operators';
import { firstValueFrom, tap } from 'rxjs';
import { UntypedFormGroup } from '@angular/forms';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	ICandidate,
	ICandidateInterview,
	ICandidateInterviewers,
	ComponentLayoutStyleEnum,
	IEmployee,
	ICandidateFeedback,
	IOrganization,
	PermissionsEnum
} from '@gauzy/contracts';
import { LocalDataSource, Cell } from 'angular2-smart-table';
import {
	CandidateFeedbacksService,
	CandidateInterviewService,
	CandidatesService,
	CandidateStore,
	EmployeesService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { ComponentEnum, distinctUntilChange, isNotEmpty } from '@gauzy/ui-core/common';
import {
	CandidateInterviewFeedbackComponent,
	CandidateInterviewMutationComponent,
	candidateInterviewRelations,
	DeleteInterviewComponent,
	hasOpenPanelSeat,
	PaginationFilterBaseComponent
} from '@gauzy/ui-core/shared';
import { InterviewActionsTableComponent } from '../../../manage-candidate-interviews/interview-panel/table-components/actions/actions.component';
import { InterviewDateTableComponent } from '../../../manage-candidate-interviews/interview-panel/table-components/date/date.component';
import { InterviewStarRatingComponent } from '../../../manage-candidate-interviews/interview-panel/table-components/rating/rating.component';
import { InterviewersTableComponent } from '../../../manage-candidate-interviews/interview-panel/table-components/interviewers/interviewers.component';
import { InterviewCriterionsTableComponent } from '../../../manage-candidate-interviews/interview-panel/table-components/criterions/criterions.component';

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-edit-candidate-interview',
    templateUrl: './edit-candidate-interview.component.html',
    styleUrls: ['./edit-candidate-interview.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class EditCandidateInterviewComponent extends PaginationFilterBaseComponent implements OnInit, OnDestroy {
	interviewList: ICandidateInterview[];
	candidateId: string;
	selectedCandidate: ICandidate;
	selectedOrganization: IOrganization;
	interviewers: ICandidateInterviewers[];
	interviewersNumber: number;
	form: UntypedFormGroup;
	loading: boolean;
	onlyPast = false;
	onlyFuture = false;
	settingsSmartTable: object;
	sourceSmartTable = new LocalDataSource();
	viewComponentName: ComponentEnum;
	dataLayoutStyle = ComponentLayoutStyleEnum.TABLE;
	tableInterviewList = [];
	employeeList: IEmployee[];
	candidates: ICandidate[];
	allInterviews: ICandidateInterview[];
	allFeedbacks: ICandidateFeedback[];
	disabled: boolean = true;
	selectedInterview: ICandidateInterview | null = null;

	constructor(
		private readonly dialogService: NbDialogService,
		private readonly candidatesService: CandidatesService,
		private readonly employeesService: EmployeesService,
		private readonly candidateFeedbacksService: CandidateFeedbacksService,
		private readonly candidateInterviewService: CandidateInterviewService,
		readonly translateService: TranslateService,
		private readonly candidateStore: CandidateStore,
		private readonly store: Store,
		private readonly toastrService: ToastrService
	) {
		super(translateService);
		this.setView();
	}

	ngOnInit() {
		this._loadSmartTableSettings();
		this._applyTranslationOnSmartTable();

		this.candidateStore.selectedCandidate$
			.pipe(
				filter((candidate: ICandidate) => !!candidate),
				tap((candidate: ICandidate) => (this.selectedCandidate = candidate)),
				untilDestroyed(this)
			)
			.subscribe((candidate) => {
				if (candidate) {
					this.selectedOrganization = this.store.selectedOrganization;
					this.candidateId = candidate.id;
					this.loadInterview();

					const { tenantId } = this.store.user;
					const { id: organizationId } = this.selectedOrganization;

					this.candidatesService
						.getAll(['user'], { organizationId, tenantId })
						.pipe(untilDestroyed(this))
						.subscribe((candidates) => {
							this.candidates = candidates.items;
						});
				}
			});
	}

	setView() {
		this.viewComponentName = ComponentEnum.INTERVIEWS;
		this.store
			.componentLayout$(this.viewComponentName)
			.pipe(
				distinctUntilChange(),
				tap((componentLayout) => (this.dataLayoutStyle = componentLayout)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	private _loadSmartTableSettings() {
		this.settingsSmartTable = {
			actions: false,
			selectedRowIndex: -1,
			columns: {
				title: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.TITLE'),
					type: 'string'
				},
				date: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.DATE'),
					type: 'custom',
					width: '120px',
					isFilterable: false,
					renderComponent: InterviewDateTableComponent,
					componentInitFunction: (instance: InterviewDateTableComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				rating: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.RATING'),
					type: 'custom',
					width: '136px',
					isFilterable: false,
					renderComponent: InterviewStarRatingComponent,
					componentInitFunction: (instance: InterviewStarRatingComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				employees: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.INTERVIEWERS'),
					type: 'custom',
					width: '155px',
					isFilterable: false,
					renderComponent: InterviewersTableComponent,
					componentInitFunction: (instance: InterviewersTableComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				criterions: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.CRITERIONS'),
					type: 'custom',
					isFilterable: false,
					renderComponent: InterviewCriterionsTableComponent,
					componentInitFunction: (instance: InterviewCriterionsTableComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
					}
				},
				location: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.LOCATION'),
					type: 'string'
				},
				note: {
					title: this.getTranslation('CANDIDATES_PAGE.MANAGE_INTERVIEWS.NOTES'),
					type: 'string',
					isFilterable: false
				},
				actions: {
					title: this.getTranslation('SM_TABLE.LAST_UPDATED'),
					width: '150px',
					type: 'custom',
					isFilterable: false,
					renderComponent: InterviewActionsTableComponent,
					componentInitFunction: (instance: InterviewActionsTableComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
						instance.updateResult.subscribe((params) => {
							switch (params.type) {
								case 'feedback':
									this.addInterviewFeedback(params.data.id);
									break;
								case 'edit':
									this.editInterview(params.data.id);
									break;
								case 'remove':
									this.removeInterview(params.data.id);
									break;
							}
						});
					}
				}
			},
			pager: {
				display: true,
				perPage: 8
			}
		};
	}

	async add() {
		const dialog = this.dialogService.open(CandidateInterviewMutationComponent, {
			context: {
				headerTitle: this.getTranslation('CANDIDATES_PAGE.EDIT_CANDIDATE.INTERVIEW.SCHEDULE_INTERVIEW'),
				selectedCandidate: this.selectedCandidate,
				interviews: this.interviewList
			}
		});
		const data = await firstValueFrom(dialog.onClose);
		if (data) {
			this.toastrService.success('TOASTR.MESSAGE.CANDIDATE_INTERVIEW_CREATED', {
				name: data.title
			});
			this.loadInterview();
		}
	}

	private interviewLoad = 0;

	private async loadInterview() {
		const load = ++this.interviewLoad;
		this.clearSelection();
		this.interviewList = [];
		this.tableInterviewList = [];
		this.allInterviews = [];
		if (!this.selectedOrganization) {
			this.loading = false;
			return;
		}
		this.loading = true;

		try {
			const { tenantId } = this.store.user;
			const { id: organizationId } = this.selectedOrganization;

			// The panel's verdicts are read with ORG_CANDIDATES_VIEW; without it the interviews still load.
			const { items: allFeedbacks = [] } = this.store.hasPermission(PermissionsEnum.ORG_CANDIDATES_VIEW)
				? await this.candidateFeedbacksService.getAll(['interviewer'], { organizationId, tenantId })
				: { items: [] };
			if (load !== this.interviewLoad) return;
			this.allFeedbacks = allFeedbacks;

			const { items } = await firstValueFrom(
				this.employeesService.getAll(['user'], {
					organizationId,
					tenantId
				})
			);
			if (load !== this.interviewLoad) return;
			this.employeeList = items;

			// The interviews' verdicts come with ORG_CANDIDATES_VIEW only, as the verdicts above do.
			const interviews = await firstValueFrom(
				this.candidateInterviewService.getAll(
					candidateInterviewRelations(
						['feedbacks', 'interviewers', 'technologies', 'personalQualities', 'candidate'],
						this.store.hasPermission(PermissionsEnum.ORG_CANDIDATES_VIEW)
					),
					{ candidateId: this.candidateId, organizationId, tenantId }
				)
			);

			if (load !== this.interviewLoad) return;
			if (interviews) {
				this.interviewList = interviews.items;
				this.allInterviews = interviews.items;
				this.tableInterviewList = [];

				if (isNotEmpty(this.interviewList)) {
					this.interviewList.forEach((interview) => {
						const employees = [];
						interview.interviewers.forEach((interviewer: ICandidateInterviewers) => {
							this.employeeList.forEach((employee: IEmployee) => {
								if (interviewer.employeeId === employee.id) {
									interviewer.employeeImageUrl = employee.user.imageUrl;
									interviewer.employeeName = employee.user.name;
									employees.push(employee);
								}
							});
						});
						this.candidates.forEach((item) => {
							if (item.id === interview.candidate.id) {
								interview.candidate.user = item.user;
							}
						});

						interview.employees = employees;
						this.tableInterviewList.push({
							...interview,
							fullName: this.selectedCandidate.user.name,
							imageUrl: this.selectedCandidate.user.imageUrl,
							showArchive: false,
							employees: employees,
							allFeedbacks: this.allFeedbacks,
							hideActions: true
						});
					});
				}
			}
			this.interviewList = this.onlyPast
				? this.filterInterviewByTime(this.interviewList, true)
				: this.interviewList;

			this.interviewList = this.onlyFuture
				? this.filterInterviewByTime(this.interviewList, false)
				: this.interviewList;

			this.tableInterviewList = this.onlyPast
				? this.filterInterviewByTime(this.tableInterviewList, true)
				: this.tableInterviewList;

			this.tableInterviewList = this.onlyFuture
				? this.filterInterviewByTime(this.tableInterviewList, false)
				: this.tableInterviewList;

			this.sourceSmartTable.load(this.tableInterviewList);
			this.setPagination({
				...this.getPagination(),
				totalItems: this.sourceSmartTable.count()
			});
		} catch (error) {
			if (load !== this.interviewLoad) return;
			this.clearSelection();
			this.interviewList = [];
			this.tableInterviewList = [];
			this.allInterviews = [];
			console.error('Error while retrieving candidate interviews', error);
			this.toastrService.danger(error);
		} finally {
			if (load === this.interviewLoad) this.loading = false;
		}
	}

	private clearSelection(): void {
		this.disabled = true;
		this.selectedInterview = null;
	}

	private currentInterview(id: string): ICandidateInterview | undefined {
		const interview = !this.loading && id ? this.interviewList?.find((item) => item.id === id) : undefined;
		if (!interview) {
			this.clearSelection();
			this.toastrService.warning('CANDIDATES_PAGE.STATISTIC.SELECT_INTERVIEW');
		}
		return interview;
	}

	async addInterviewFeedback(id: string) {
		const currentInterview = this.currentInterview(id);
		if (!currentInterview) {
			return;
		}
		if (hasOpenPanelSeat(currentInterview)) {
			const dialog = this.dialogService.open(CandidateInterviewFeedbackComponent, {
				context: {
					currentInterview: currentInterview,
					candidateId: this.selectedCandidate.id,
					interviewId: id
				}
			});
			const data = await firstValueFrom(dialog.onClose);
			if (data) {
				this.toastrService.success('TOASTR.MESSAGE.INTERVIEW_FEEDBACK_CREATED', {
					name: currentInterview.title
				});
				this.loadInterview();
			}
		} else {
			this.toastrService.warning('TOASTR.MESSAGE.CANDIDATE_FEEDBACK_ABILITY');
		}
	}

	async editInterview(id: string) {
		const currentInterview = this.currentInterview(id);
		if (!currentInterview) {
			return;
		}
		const dialog = this.dialogService.open(CandidateInterviewMutationComponent, {
			context: {
				headerTitle: this.getTranslation('CANDIDATES_PAGE.EDIT_CANDIDATE.INTERVIEW.EDIT_INTERVIEW'),
				editData: currentInterview,
				selectedCandidate: this.selectedCandidate,
				interviewId: id,
				interviews: this.interviewList
			}
		});
		const data = await firstValueFrom(dialog.onClose);
		if (data) {
			this.toastrService.success('TOASTR.MESSAGE.CANDIDATE_INTERVIEW_UPDATED', {
				name: data.title
			});
			this.loadInterview();
		}
	}

	isPastInterview(interview: ICandidateInterview) {
		const now = new Date().getTime();
		if (new Date(interview.startTime).getTime() > now) {
			return false;
		} else {
			return true;
		}
	}
	changePast(checked: boolean) {
		this.onlyPast = checked;
		if (this.onlyFuture) {
			this.onlyFuture = false;
		}
		this.loadInterview();
	}
	changeFuture(checked: boolean) {
		this.onlyFuture = checked;
		if (this.onlyPast) {
			this.onlyPast = false;
		}
		this.loadInterview();
	}
	filterInterviewByTime(list: ICandidateInterview[], isPast: boolean) {
		const now = new Date().getTime();
		return list.filter((item) =>
			isPast ? new Date(item.startTime).getTime() < now : new Date(item.startTime).getTime() > now
		);
	}

	async removeInterview(id: string) {
		const currentInterview = this.currentInterview(id);
		if (!currentInterview) {
			return;
		}
		const dialog = this.dialogService.open(DeleteInterviewComponent, {
			context: {
				interview: currentInterview
			}
		});
		const data = await firstValueFrom(dialog.onClose);
		if (data) {
			this.toastrService.success('TOASTR.MESSAGE.CANDIDATE_INTERVIEW_DELETED', {
				name: data.title
			});
			this.loadInterview();
		}
	}

	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange
			.pipe(
				tap(() => this._loadSmartTableSettings()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngOnDestroy() {
		this.interviewLoad++;
	}

	selectInterview(interview: { isSelected: boolean; data: ICandidateInterview }) {
		const id = !this.loading && interview?.isSelected ? interview.data?.id : undefined;
		const selected = id ? this.interviewList?.find((item) => item.id === id) : undefined;
		this.selectedInterview = selected ?? null;
		this.disabled = !selected;
	}
}
