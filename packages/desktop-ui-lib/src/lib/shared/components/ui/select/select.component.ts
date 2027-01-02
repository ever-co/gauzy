import { ChangeDetectionStrategy, Component, EventEmitter, forwardRef, Input, Output } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { NgSelectComponent, NgOptionTemplateDirective, NgLabelTemplateDirective } from '@ng-select/ng-select';
import { NbTooltipModule } from '@nebular/theme';
import { NgTemplateOutlet, UpperCasePipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
    selector: 'gauzy-select',
    templateUrl: './select.component.html',
    styleUrls: ['./select.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    providers: [
        {
            provide: NG_VALUE_ACCESSOR,
            useExisting: forwardRef(() => SelectComponent),
            multi: true
        }
    ],
    imports: [NgSelectComponent, FormsModule, NbTooltipModule, NgOptionTemplateDirective, NgTemplateOutlet, NgLabelTemplateDirective, UpperCasePipe, TranslatePipe]
})
export class SelectComponent implements ControlValueAccessor {
	private _selectedItem: string = null;
	private _items: any[] = [];
	private _bindLabel: string = 'id';
	private _bindValue: string = 'name';
	private _disabled: boolean = false;
	private _tooltipText: string = null;
	private _placeholder: string = null;
	private _label: string = null;
	private _hasError: boolean = false;
	private _canAddTag: boolean = false;
	private _isLoading: boolean = false;
	private _addTagText: string = null;
	private _clearable: boolean = true;
	private _typeToSearchText: string = 'FORM.PLACEHOLDERS.TYPE_SEARCH_REQUEST';
	private _typeahead!: Subject<string>;
	private _addTag!: Function;

	@Output() clear = new EventEmitter<void>();
	@Output() modelChange = new EventEmitter<any>();
	@Output() scrollToEnd = new EventEmitter<any>();
	/** The panel opened. */
	@Output() opened = new EventEmitter<void>();

	onChange: (value: any) => void = () => {};
	onTouched: () => void = () => {};

	// Getter and Setter for searchTextPlaceholder
	@Input()
	public get typeToSearchText(): string {
		return this._typeToSearchText;
	}
	public set typeToSearchText(value: string) {
		this._typeToSearchText = value;
	}

	// Getter and Setter for selectedItem
	@Input()
	public get selectedItem(): any {
		return this._selectedItem;
	}
	public set selectedItem(value: any) {
		this._selectedItem = value;
		this.onTouched();
	}

	// Getter and Setter for items
	@Input()
	public get items(): any[] {
		return this._items;
	}
	public set items(value: any[]) {
		this._items = [...value];
	}

	// Getter and Setter for bindLabel
	@Input()
	public get bindLabel(): string {
		return this._bindLabel;
	}
	public set bindLabel(value: string) {
		this._bindLabel = value;
	}

	// Getter and Setter for bindValue
	@Input()
	public get bindValue(): string {
		return this._bindValue;
	}
	public set bindValue(value: string) {
		this._bindValue = value;
	}

	// Getter and Setter for disabled
	@Input()
	public get disabled(): boolean {
		return this._disabled;
	}
	public set disabled(value: boolean) {
		this._disabled = value;
	}

	// Getter and Setter for tooltipText
	@Input()
	public get tooltipText(): string {
		return this._tooltipText;
	}
	public set tooltipText(value: string) {
		this._tooltipText = value;
	}

	// Getter and Setter for placeholder
	@Input()
	public get placeholder(): string {
		return this._placeholder;
	}
	public set placeholder(value: string) {
		this._placeholder = value;
	}

	// Getter and Setter for label
	@Input()
	public get label(): string {
		return this._label;
	}
	public set label(value: string) {
		this._label = value;
	}

	// Getter and Setter for hasError
	@Input()
	public get hasError(): boolean {
		return this._hasError;
	}
	public set hasError(value: boolean) {
		this._hasError = value;
	}

	// Getter and Setter for canAddTag
	@Input()
	public get canAddTag(): boolean {
		return this._canAddTag;
	}
	public set canAddTag(value: boolean) {
		this._canAddTag = value;
	}

	// Getter and Setter for isLoading
	@Input()
	public get isLoading(): boolean {
		return this._isLoading;
	}
	public set isLoading(value: boolean) {
		this._isLoading = value;
	}

	// Getter and Setter for addTagText
	@Input()
	public get addTagText(): string {
		return this._addTagText;
	}
	public set addTagText(value: string) {
		this._addTagText = value;
	}

	// Getter and Setter for clearable
	@Input()
	public get clearable(): boolean {
		return this._clearable;
	}
	public set clearable(value: boolean) {
		this._clearable = value;
	}

	// Getter and Setter for addTag function
	@Input()
	public get addTag(): Function {
		return this._addTag;
	}
	public set addTag(value: Function) {
		this._addTag = value;
	}

	// Getter and Setter for selectedItem
	@Input()
	public get typeahead(): Subject<string> {
		return this._typeahead;
	}
	public set typeahead(value: Subject<string>) {
		this._typeahead = value;
	}
	/**
	 * The term last typed into the search box, while it still filters the `typeahead` results.
	 *
	 * ng-select up to 21 pushed `null` into `[typeahead]` whenever it cleared a typed search — on
	 * close, on select (which closes) and on clear — so the selectors behind this component (task,
	 * project, client, team) reloaded their full list. ng-select 24 only emits while typing
	 * ("select/close/clear do not emit"), which left the next opening showing the last search's
	 * results under an empty search box. {@link resetSearch} restores the old behaviour.
	 */
	private searchTerm: string | null = null;

	/** Remembers what was typed (ng-select's `(search)` fires on every keystroke). */
	public onSearch(event: { term?: string | null } | null): void {
		this.searchTerm = event?.term || null;
	}

	/** The panel closed (also after a pick): a typed search ends here, as before ng-select 24. */
	public onClose(): void {
		this.resetSearch();
	}

	/**
	 * Tells the `typeahead` subscriber the search is over (`null`), exactly when ng-select 21 did:
	 * only if a term had been typed, so opening and closing without searching reloads nothing.
	 */
	private resetSearch(): void {
		if (!this.searchTerm) {
			return;
		}
		this.searchTerm = null;
		this.typeahead?.next(null);
	}

	// Handle clear action
	public onClear() {
		this.resetSearch();
		this.clear.emit();
		this.onChange(null);
	}

	// Emit model change event
	public onModelChange(event: any) {
		this.modelChange.emit(event);
		this.onChange(event);
	}

	public onScrollToEnd() {
		this.scrollToEnd.emit();
	}

	// ControlValueAccessor methods
	writeValue(value: any): void {
		this.selectedItem = value;
		this.onChange(value);
	}

	registerOnChange(fn: any): void {
		this.onChange = fn;
	}

	registerOnTouched(fn: any): void {
		this.onTouched = fn;
	}

	setDisabledState(isDisabled: boolean): void {
		this._disabled = isDisabled;
	}
}
