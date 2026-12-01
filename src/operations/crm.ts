import { type JSONSchema, type Operation, arr, bool, num, obj, str } from "./types";

// EasyParcel Plus CRM, organization API v1 (open-api/crm/v1 on org_api_base_url). Paths and
// fields follow the API's own reference: GET <org_api_base_url>/open-api/crm/v1/docs.md.
// Switching CRM on or off, its terms, Delete All, export, imports, merge, split and deleting a
// customer are not in the API: they stay in the portal.

const PREFIX = "open-api/crm/v1";

/** What every CRM operation shares: the organization API host, acting on an organization. */
const crm = { group: "crm", host: "org", scope: "organization" } as const;

/** The server's limits, said in the help of the commands they apply to. */
const PAGE_NOTE = "`limit` 1-100 and a whole `offset` page through it (else 400 FIELD_INVALID).";
const BODY_NOTE = "The request body is at most 1 MB.";
const TAG_CAP_NOTE =
  "At most 1,000 customers per call, counted from `customer_ids` or from the customers the `filter` matches " +
  "(else 413 TOO_MANY_ROWS: narrow the filter or send ids); at most 50 `tag_ids`.";

const paging = { limit: num("Rows, 1-100"), offset: num("Rows to skip, from 0") };

const ids = (description?: string): JSONSchema => arr(num(), description);
const days = (description: string): JSONSchema => ({ ...num(description), minimum: 1 });

/** The customer list's filters, as the portal's list sends them. The API accepts the list's other filters too. */
const filterFields: Record<string, JSONSchema> = {
  q: str("Search text: a name, phone, email, chat handle, order or tracking number"),
  tag_ids: ids("Customers with any of these tags"),
  exclude_tag_ids: ids("Customers with none of these tags"),
  orders_min: num("At least this many orders"),
  orders_max: num("At most this many orders"),
  spend_min: num("Spent at least this much"),
  spend_max: num("Spent at most this much"),
  spend_currency: str('ISO currency of the spend filters, e.g. "MYR"'),
  last_order: {
    ...str("Last order: within_days / over_days take last_order_days; range takes last_order_from / last_order_to"),
    enum: ["within_days", "over_days", "within_30", "within_90", "within_180", "over_180", "range"],
  },
  last_order_days: days("Days for last_order within_days / over_days"),
  last_order_from: str("YYYY-MM-DD, with last_order range"),
  last_order_to: str("YYYY-MM-DD, with last_order range"),
  countries: arr(str(), "ISO 3166-1 alpha-2 codes of the main address"),
  states: arr(str(), "ISO 3166-2 codes of the main address (see `ep crm locations`)"),
  sources: arr(str(), "Data source tokens (see `ep crm source-details`)"),
  phone: str("A phone number"),
};

const sortFields: Record<string, JSONSchema> = {
  sort: { ...str(), enum: ["last_order", "orders", "spend", "name", "customer_since"] },
  dir: { ...str(), enum: ["asc", "desc"] },
};

const addressFields: Record<string, JSONSchema> = {
  address1: str("Up to 200 characters"),
  address2: str("Up to 200 characters"),
  city: str("Up to 100 characters"),
  postcode: str("Up to 45 characters"),
  state: str('ISO 3166-2, e.g. "MY-10" (sets the country)'),
  country_code: str("ISO 3166-1 alpha-2 (default: the organization's billing country)"),
  is_main: bool("The main address"),
};

const newAddress = obj({
  ...addressFields,
  save_to_address_book: bool("Also save it to a shipping account's Address Book"),
  address_book_account_id: num("The shipping account whose Address Book gets it (with save_to_address_book)"),
});

const emailItem: JSONSchema = { type: ["string", "object"], description: 'An address, or {"value": "<address>", "is_main": true}' };

const ADDRESS_BOOK_NOTE =
  "An address with `save_to_address_book: true` and an `address_book_account_id` is also saved to that shipping account's " +
  "Address Book: only an account linked to the organization where you hold a live seat with Address Book access " +
  "(else 400 ADDRESS_BOOK_NOT_ALLOWED).";

const customerIdEdge = { param: "customer_id", from: "crm.search", field: "rows[].id" } as const;
const tagIdsEdge = { param: "tag_ids", from: "crm.tag-list", field: "tags[].id" } as const;
const tagIdEdge = { param: "tag_id", from: "crm.tag-list", field: "tags[].id" } as const;
const segmentIdEdge = { param: "segment_id", from: "crm.segment-list", field: "saved_segments[].id" } as const;
const bookAccountEdge = {
  param: "addresses[].address_book_account_id",
  from: "account.list",
  field: "[].account_id",
  when: "saving to the Address Book",
  note: "An account linked to this organization.",
} as const;

/** Bulk tag or untag: by `customer_ids`, or by the list's `filter`. */
function tagCustomers(command: string, action: "assign" | "remove", summary: string): Operation {
  return {
    ...crm,
    id: `crm.${command}`,
    command,
    summary,
    description: `Name the customers by \`customer_ids\`, or send the customer list's \`filter\` instead (as \`ep crm search\` takes it). ${TAG_CAP_NOTE}`,
    method: "POST",
    path: `${PREFIX}/customers/tags/${action}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        tag_ids: ids("Tag ids, at most 50"),
        customer_ids: ids("Customer ids, at most 1,000"),
        filter: obj(filterFields),
      },
      ["tag_ids"],
    ),
    example: { customer_ids: action === "assign" ? [12, 13] : [12], tag_ids: [3] },
    prerequisites: [tagIdsEdge, { param: "customer_ids", from: "crm.search", field: "rows[].id", when: "naming customers by id" }],
  };
}

/** DELETE {prefix}/<path>/{<param>}: a mutating call whose only field is the id. */
function deleteById(command: string, summary: string, path: string, param: string, edge: Operation["prerequisites"], example: number): Operation {
  return {
    ...crm,
    id: `crm.${command}`,
    command,
    summary,
    method: "DELETE",
    path: `${PREFIX}/${path}/{${param}}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ [param]: num() }, [param]),
    example: { [param]: example },
    prerequisites: edge,
  };
}

export const crmOperations: Operation[] = [
  // Overview
  {
    ...crm,
    id: "crm.me",
    command: "me",
    summary: "The organization, what you may do in CRM, and the plan; read this first",
    method: "GET",
    path: `${PREFIX}/me`,
    body: "none",
    examples: ["ep crm me --organization ABCDEF"],
  },
  {
    ...crm,
    id: "crm.summary",
    command: "summary",
    summary: "Customer counts and the state of the customer list",
    method: "GET",
    path: `${PREFIX}/summary`,
    body: "none",
  },
  {
    ...crm,
    id: "crm.dashboard",
    command: "dashboard",
    summary: "The CRM dashboard figures for a period",
    method: "GET",
    path: `${PREFIX}/dashboard`,
    body: "json",
    queryParams: "all",
    schema: obj({
      period: { ...str("Default 30d; custom takes from and to"), enum: ["7d", "30d", "90d", "365d", "all", "custom"] },
      from: str("YYYY-MM-DD, with period custom"),
      to: str("YYYY-MM-DD, with period custom"),
    }),
    example: { period: "30d" },
  },
  {
    ...crm,
    id: "crm.activity",
    command: "activity",
    summary: "The CRM activity log, newest first",
    description: `Everyone's entries with the crm:manage permission, else only your own. ${PAGE_NOTE}`,
    method: "GET",
    path: `${PREFIX}/activity`,
    body: "json",
    queryParams: "all",
    schema: obj({
      actions: arr(str(), "Only these actions"),
      actor: str('A user id, "staff" or "system"'),
      from: str("YYYY-MM-DD"),
      to: str("YYYY-MM-DD"),
      customer_id: num("Only this customer's entries"),
      ...paging,
      before_id: num("Entries older than this id"),
    }),
    example: { customer_id: 12, limit: 20 },
    prerequisites: [{ ...customerIdEdge, when: "one customer's entries" }],
  },

  // Customers
  {
    ...crm,
    id: "crm.search",
    command: "search",
    summary: "Search the customer list with the list's filters",
    description:
      `A read sent as POST: the filters travel in the body, never in a URL. ${PAGE_NOTE} (default 25). ` +
      `Any filter of the portal's customer list is accepted. ${BODY_NOTE}`,
    method: "POST",
    path: `${PREFIX}/customers/search`,
    body: "json",
    schema: obj({ ...filterFields, ...sortFields, ...paging }),
    example: { q: "aisyah", orders_min: 2, last_order: "within_days", last_order_days: 90, limit: 50, offset: 0 },
    examples: [`ep crm search --data '{"q":"aisyah"}'`, `ep crm search --data '{"tag_ids":[3],"limit":100,"offset":100}'`],
    prerequisites: [{ ...tagIdsEdge, when: "filtering by tag" }],
    provides: ["rows[].id"],
  },
  {
    ...crm,
    id: "crm.count",
    command: "count",
    summary: "How many customers a filter matches",
    description: `A read sent as POST, with the same filters as \`ep crm search\`. ${BODY_NOTE}`,
    method: "POST",
    path: `${PREFIX}/customers/count`,
    body: "json",
    schema: obj(filterFields),
    example: { q: "aisyah", orders_min: 2, last_order: "within_days", last_order_days: 90 },
    prerequisites: [{ ...tagIdsEdge, when: "filtering by tag" }],
  },
  {
    ...crm,
    id: "crm.locations",
    command: "locations",
    summary: "The countries and states customers are in, for the location filter",
    method: "GET",
    path: `${PREFIX}/customers/locations`,
    body: "none",
  },
  {
    ...crm,
    id: "crm.source-details",
    command: "source-details",
    summary: "The data sources customers came from, for the source filter",
    method: "GET",
    path: `${PREFIX}/customers/source-details`,
    body: "none",
  },
  {
    ...crm,
    id: "crm.customer-get",
    command: "customer-get",
    summary: "One customer's profile",
    method: "GET",
    path: `${PREFIX}/customers/{customer_id}`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ customer_id: num("Customer id") }, ["customer_id"]),
    example: { customer_id: 12 },
    prerequisites: [customerIdEdge],
  },
  {
    ...crm,
    id: "crm.customer-orders",
    command: "customer-orders",
    summary: "A customer's orders, newest first",
    description: PAGE_NOTE,
    method: "GET",
    path: `${PREFIX}/customers/{customer_id}/orders`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj(
      {
        customer_id: num("Customer id"),
        q: str("Search the orders"),
        result: str("Delivery result, e.g. delivered, returned, failed_attempt"),
        source: str("Data source token"),
        shipment: { ...str("with: shipped; without: not shipped yet"), enum: ["with", "without"] },
        ...paging,
      },
      ["customer_id"],
    ),
    example: { customer_id: 12, limit: 20 },
    prerequisites: [customerIdEdge],
  },
  {
    ...crm,
    id: "crm.customer-create",
    command: "customer-create",
    summary: "Add a customer by hand",
    description: `The phone number identifies the customer and cannot be changed later. ${ADDRESS_BOOK_NOTE} ${BODY_NOTE}`,
    method: "POST",
    path: `${PREFIX}/customers`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        phone: str('Phone number, e.g. "+60123456789" (or {"number": "...", "country": "MY"})'),
        name: str("Up to 200 characters"),
        company: str("Up to 200 characters"),
        emails: arr(emailItem, "Up to 20"),
        addresses: arr(newAddress, "Up to 20"),
        tag_ids: ids("Tags to put on the customer, at most 50"),
        note: str("A first note, up to 2,000 characters"),
      },
      ["phone"],
    ),
    example: { name: "Aisyah Rahman", phone: "+60123456789", emails: ["aisyah@example.com"], tag_ids: [3] },
    prerequisites: [{ ...tagIdsEdge, when: "tagging the new customer" }, bookAccountEdge],
    provides: ["id"],
  },
  {
    ...crm,
    id: "crm.customer-update",
    command: "customer-update",
    summary: "Change a customer's name, company, emails or addresses",
    description:
      "Send only what you change. The phone cannot be changed (400 PHONE_NOT_EDITABLE). Email and address ids to remove, " +
      `update or make main come from \`ep crm customer-get\`. ${ADDRESS_BOOK_NOTE} ${BODY_NOTE}`,
    method: "PATCH",
    path: `${PREFIX}/customers/{customer_id}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      {
        customer_id: num("Customer id"),
        name: str("Up to 200 characters"),
        company: str("Up to 200 characters"),
        emails: obj({
          add: arr(emailItem, "Up to 20"),
          remove: ids("Email ids to remove"),
          main_id: num("Email id to make main"),
        }),
        addresses: obj({
          add: arr(newAddress, "Up to 20"),
          update: arr(obj({ id: num("Address id"), ...addressFields })),
          remove: ids("Address ids to remove"),
          main_id: num("Address id to make main"),
        }),
      },
      ["customer_id"],
    ),
    example: { customer_id: 12, name: "Aisyah R." },
    prerequisites: [customerIdEdge],
  },
  tagCustomers("tag-assign", "assign", "Put tags on customers, by id or by a list filter"),
  tagCustomers("tag-unassign", "remove", "Take tags off customers, by id or by a list filter"),

  // Notes
  {
    ...crm,
    id: "crm.note-list",
    command: "note-list",
    summary: "A customer's notes, newest first",
    description: PAGE_NOTE,
    method: "GET",
    path: `${PREFIX}/customers/{customer_id}/notes`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ customer_id: num("Customer id"), ...paging }, ["customer_id"]),
    example: { customer_id: 12, limit: 20 },
    prerequisites: [customerIdEdge],
    provides: ["notes[].id"],
  },
  {
    ...crm,
    id: "crm.note-create",
    command: "note-create",
    summary: "Add a note to a customer",
    method: "POST",
    path: `${PREFIX}/customers/{customer_id}/notes`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ customer_id: num("Customer id"), body: str("The note, up to 2,000 characters") }, ["customer_id", "body"]),
    example: { customer_id: 12, body: "Prefers delivery after 6 PM." },
    prerequisites: [customerIdEdge],
    provides: ["note.id"],
  },
  deleteById("note-delete", "Delete a note", "notes", "note_id", [{ param: "note_id", from: "crm.note-list", field: "notes[].id" }], 34),

  // Tags
  {
    ...crm,
    id: "crm.tag-list",
    command: "tag-list",
    summary: "List tags, A-Z, with their customer counts",
    method: "GET",
    path: `${PREFIX}/tags`,
    body: "none",
    provides: ["tags[].id"],
  },
  {
    ...crm,
    id: "crm.tag-create",
    command: "tag-create",
    summary: "Create a tag",
    method: "POST",
    path: `${PREFIX}/tags`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ name: str("1-100 characters") }, ["name"]),
    example: { name: "VIP" },
    provides: ["tag.id"],
  },
  {
    ...crm,
    id: "crm.tag-rename",
    command: "tag-rename",
    summary: "Rename a tag",
    method: "PATCH",
    path: `${PREFIX}/tags/{tag_id}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ tag_id: num("Tag id"), name: str("1-100 characters") }, ["tag_id", "name"]),
    example: { tag_id: 3, name: "VIP buyers" },
    prerequisites: [tagIdEdge],
  },
  {
    ...deleteById("tag-delete", "Delete a tag", "tags", "tag_id", [tagIdEdge], 3),
    description: "Takes the tag off every customer, then deletes it.",
  },

  // Saved segments
  {
    ...crm,
    id: "crm.segment-list",
    command: "segment-list",
    summary: "List saved segments, A-Z",
    method: "GET",
    path: `${PREFIX}/saved-segments`,
    body: "none",
    provides: ["saved_segments[].id"],
  },
  {
    ...crm,
    id: "crm.segment-counts",
    command: "segment-counts",
    summary: "How many customers each saved segment matches",
    method: "GET",
    path: `${PREFIX}/saved-segments/counts`,
    body: "json",
    bodyRequired: true,
    queryParams: "all",
    schema: obj({ ids: ids("Saved segment ids, at most 50") }, ["ids"]),
    example: { ids: [3, 5, 9] },
    prerequisites: [{ param: "ids", from: "crm.segment-list", field: "saved_segments[].id" }],
  },
  {
    ...crm,
    id: "crm.segment-create",
    command: "segment-create",
    summary: "Save a customer list filter as a segment",
    description: `\`filters\` takes the filters \`ep crm search\` takes. ${BODY_NOTE}`,
    method: "POST",
    path: `${PREFIX}/saved-segments`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj({ name: str("1-100 characters"), filters: obj({ ...filterFields, ...sortFields }), pinned: bool() }, ["name", "filters"]),
    example: { name: "Repeat buyers", filters: { orders_min: 2 } },
    provides: ["saved_segment.id"],
  },
  {
    ...crm,
    id: "crm.segment-update",
    command: "segment-update",
    summary: "Rename a saved segment or change its filters",
    description: `Send a name, filters or both. ${BODY_NOTE}`,
    method: "PATCH",
    path: `${PREFIX}/saved-segments/{segment_id}`,
    mutating: true,
    body: "json",
    bodyRequired: true,
    schema: obj(
      { segment_id: num("Saved segment id"), name: str("1-100 characters"), filters: obj({ ...filterFields, ...sortFields }), pinned: bool() },
      ["segment_id"],
    ),
    example: { segment_id: 5, name: "Loyal buyers" },
    prerequisites: [segmentIdEdge],
  },
  deleteById("segment-delete", "Delete a saved segment", "saved-segments", "segment_id", [segmentIdEdge], 5),
];
