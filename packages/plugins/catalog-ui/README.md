<!-- markdownlint-configure-file
{
  "MD043": {
    "headings": [
      "# @gauzy/plugin-catalog-ui",
      "## Switch",
      "## What it shows",
      "## Not yet in this plugin",
      "## Tests"
    ]
  }
}
-->

# @gauzy/plugin-catalog-ui

The Angular side of the Gauzy **item catalog**
([`@gauzy/plugin-catalog`](../catalog/README.md)): the pages under
`/pages/catalog` that arrange the items of the inventory for selling. Items are
still created and priced on the inventory pages; nothing there changes.

Spec: `docs/specs/features/item-catalogue/` (`spec.md`, `plan.md`).

## Switch

Two features have to be on for the tenant: `FEATURE_CATALOG`, which turns the
API routes on, and `FEATURE_ITEM_MASTER`, which is off by default.

- The menu entry (Organization, Catalog, right after Inventory) appears only
  with both on, for a person who holds `PRODUCTS_VIEW`.
- With either one off, every address of the plugin leads to the inventory page.
- `/pages/catalog/products` always leads to the inventory page: it is the link
  the feature list has for the catalog, and the products are managed there.
- Other plugins may register pages of their own under `/pages/catalog`.

| Page        | Address                                                   | Permission         | To change something                      |
| ----------- | --------------------------------------------------------- | ------------------ | ---------------------------------------- |
| Items       | `/pages/catalog/items`, `/pages/catalog/items/:productId` | `PRODUCTS_VIEW`    | `PRODUCTS_EDIT`                          |
| Collections | `/pages/catalog/collections?collection=<id>`              | `COLLECTIONS_VIEW` | `COLLECTIONS_CREATE`, `_EDIT`, `_DELETE` |
| Units       | `/pages/catalog/units`                                    | `UNITS_VIEW`       | `UNITS_EDIT`                             |

The names of the items need `ORG_INVENTORY_VIEW`, the channels `CHANNELS_VIEW`,
and uploading an image `MEDIA_GALLERY_ADD`. Where one is missing the panel says
so and the rest of the page works. Without `ORG_INVENTORY_VIEW` only its variants
say whose an item is, so the page of an item without variants stays closed then.

## What it shows

- **Items**: a searchable list that leads to one page per item with the sales
  channels it is published on, the items it leads to by kind, and its variants.
  A variant follows its item until it gets channels of its own, which only
  narrow those of the item; its images and tags are changed there too.
- **Collections**: the tree, and for the chosen collection its settings, the
  items and single variants in it with their order, and its channels.
- **Units**: the units of each family with the factor to the one the family is
  measured in; new units, changes and archiving.

The panels (`ngx-product-publication`, `ngx-variant-publication`,
`ngx-product-relations`, `ngx-variant-media`, `ngx-variant-tags`) take only ids:
the one of the item or of the variant, and `ngx-variant-publication` both. So
another page of the item can show them as they are.

Lists the API writes whole (members, channels, images, tags) are read again
right before they are written, so what somebody else added meanwhile stays. A
change that lands between that read and the write is lost: the API has no way to
refuse a list that is out of date.

## Not yet in this plugin

- The rules of a collection and a preview of what they match: the API has no
  route that reads or writes them. The page says so for such a collection.
- The picture of a collection, and new families of units.
- Languages other than English for the plugin's own texts.

## Tests

`yarn nx test plugin-catalog-ui`
