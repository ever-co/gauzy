import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ITag } from '@gauzy/contracts';

/**
 * What the pages take from the app's shared packages, as plain tokens. A page spec replaces those packages at the
 * module boundary, because their barrels load the app's whole service graph.
 */

/** The app's tag input, of which a panel uses the tags it is given and the event with the ones picked. */
@Component({ selector: 'ga-tags-color-input', template: '' })
class TagsColorInputStubComponent {
	@Input() label?: boolean;
	@Input() isOrgLevel?: boolean;
	@Input() accessibleLabel?: string;
	@Input() selectedTags?: ITag[];
	@Output() selectedTagsEvent = new EventEmitter<ITag[]>();
}

export const coreStubs = () => ({
	Store: class Store {},
	ImageAssetService: class ImageAssetService {},
	NavMenuBuilderService: class NavMenuBuilderService {},
	PermissionsGuard: class PermissionsGuard {}
});

export const sharedStubs = () => ({
	ConfirmComponent: class ConfirmComponent {},
	TagsColorInputModule: TagsColorInputStubComponent
});
