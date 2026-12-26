# Writing an enricher

An **enricher** teaches the app to add detail to a bank transaction by reading what the vendor recorded for it: the order email, the record a vendor's HTTP API returns, or, for a vendor that only answers a real browser session, what the user's own browser reads from the vendor's site. Swiggy and Zomato (email) and Blinkit (browser) ship: a transaction paid to them gains the restaurant or store, the items and the bill.

This guide is for developers, and for AI agents working on their behalf. It covers:

1. [How it fits together](#how-it-fits-together)
2. [Add a vendor to an existing category](#add-a-vendor-to-an-existing-category) (the 10-minute path)
3. [Add a new category](#add-a-new-category) (shopping, vehicles, groceries…)
4. [The provider contract](#the-provider-contract)
5. [Sources and credentials](#sources-and-credentials) (email, or a vendor's API)
6. [Writing `parse()`](#writing-parse)
7. [Matching an order to a transaction](#matching-an-order-to-a-transaction)
8. [Worked examples](#worked-example-a-fuel-receipt) (email, and API)
9. [Try it, test it](#try-it-test-it)
10. [Pitfalls](#pitfalls)
11. [Ask an AI agent to write it](#ask-an-ai-agent-to-write-it)

## How it fits together

```
 SOURCE: where records come from           (provider.source)
   Gmail   search the vendor's senders ──▶ emails          ┐
   API     call the vendor's API with   ──▶ JSON records   ┤
           the household's stored key                      │
   Browser the user's own browser reads ──▶ JSON records   ┤
           the vendor's site (a bookmark)                  │
                                                           │  provider.parse(record)
                                                           ▼
 PARSER                                              ParsedOrder   (restaurant, items, charges, total, details)
                                                           │  matchOrders(...)  vendor name + amount + date
                                                           ▼
 MATCH + STORE                       transaction_enrichments row ◀──▶ a bank transaction
                                                           │
                                                           ▼
                                           the (i) popover on transactions and invoices
```

A provider is three separate things: **where its records come from** (`source`), **how one record becomes an order** (`parse`), and **which bank rows it pays for** (`matchesTransaction`). Everything from `ParsedOrder` onward is shared by all providers, whatever their source.

A household opts in per vendor (Settings → Connectors). Only opted-in vendors are read: their senders are searched in Gmail, or their API is called with the credentials the household stored. The same code runs from the "Order details" dialog (a date range) and automatically after a statement import.

Everything a vendor needs lives in **one provider file** in `packages/enrichers`. Nothing else knows vendors by name: the API, the database and the web app all work from what the providers declare. Adding a vendor or a category touches only that package.

| Where | What |
| --- | --- |
| `packages/enrichers/src/types.ts` | `EnrichmentProvider`, its sources (`GmailSource`, `ApiSource`, `BrowserSource`), `ParsedOrder`, `EnrichmentCategoryDef`: the contract |
| `packages/enrichers/src/providers/` | One file per vendor |
| `packages/enrichers/src/registry.ts` | The list of providers. Add a line here |
| `packages/enrichers/src/categories.ts` | The list of categories (menus). Add an entry here |
| `packages/enrichers/src/html.ts`, `pdf.ts` | Helpers: `htmlToLines`, `parseMoney`, `pdfToText` |
| `packages/enrichers/src/matcher.ts` | Pairs orders with transactions |
| `packages/enrichers/examples/` | A complete, unregistered example and its sample email |
| `packages/enrichers/scripts/try.ts` | Runs a provider on a saved `.eml` (or, for an API provider, a saved `.json`) |
| `apps/api/src/services/enrichment-sources/` | One runner per kind of source: `gmail.source.ts`, `api.source.ts`. Not touched when adding a vendor |
| `apps/api/src/services/enrichment.service.ts` | Runs the sources, then matches and stores. Knows no source or vendor by name. `pushBrowserRecords` takes records a browser sends |
| `apps/web/lib/bookmarklet.ts`, `apps/web/app/(app)/sync/[providerId]/` | The bookmark a browser source runs, and the Wridhy window it hands records to. Not touched when adding a vendor |
| `apps/api/src/services/integration-credentials.service.ts` | Stores a household's API credentials, encrypted |

## Add a vendor to an existing category

1. **Save real samples.** For an email vendor, export two or three order emails as `.eml` (Gmail: ⋮ → *Download message*) into `.for_agents/<vendor>/`. For an API vendor, save a few response bodies as `.json` there. That folder is untracked on purpose: real emails and API responses hold names, addresses and order data. **Never commit them.**
2. **Create `src/providers/<vendor>.provider.ts`.** Copy `examples/fuel-station.provider.ts` (email) or `examples/fuel-api.provider.ts` (API) and change the details.
3. **Register it** in `src/registry.ts`:

   ```ts
   import { myVendorProvider } from './providers/myvendor.provider.js'
   const providers: EnrichmentProvider[] = [swiggyProvider, zomatoProvider, myVendorProvider]
   ```

4. **Run it on your saved emails** until the output is right ([Try it](#try-it-test-it)).
5. **Add a test** with an anonymised copy of the email layout ([Test it](#try-it-test-it)).
6. `pnpm type-check` and `pnpm --filter @wridhy/enrichers test`.

That is all. The vendor now appears under its category's menu in Settings → Connectors with an opt-in switch, is read when switched on (searched in Gmail, or fetched from its API), and shows in the (i) popover.

## Add a new category

A category is a menu under Settings → Connectors ("Food Delivery Orders"). To add one, **add an entry in `src/categories.ts`**:

```ts
export const ENRICHMENT_CATEGORIES: readonly EnrichmentCategoryDef[] = [
  { id: 'food', label: 'Food Delivery Orders', description: '…', icon: 'utensils-crossed' },
  {
    id: 'vehicles',
    label: 'Vehicle Expenses',
    description: 'Add litres, rate and vehicle to fuel and service payments. Receipts are read from your connected email.',
    icon: 'car', // a name listed in ICONS, see below
  },
]
```

Then set `category: 'vehicles'` on a provider. The menu and its switches appear on their own: the API sends the category list and the web app draws it. The one web change is the icon: if its name is not already in `ICONS` in `apps/web/components/enrichment/connector-sections.tsx`, add it there, or the menu shows a plug. A category with no provider is not shown.

(A category's `description` is shown above its providers and says "read from your connected email". If a category's providers use an API, reword it.)

The registry checks this when the API starts. A provider whose `category` is not in `categories.ts`, or two providers with the same `id`, stop start-up with a message naming the fix.

If a category's data does not fit `items` and `charges` (a fuel receipt has litres and a vehicle number), put it in `details`: label/value rows shown in the popover. See the [example](#worked-example-a-fuel-receipt).

## The provider contract

```ts
interface ProviderBase {
  readonly id: string                 // stored in the database. Never change it after release
  readonly displayName: string        // "Swiggy": shown on the switch and in the popover
  readonly category: string           // an id from categories.ts
  readonly matchOptions?: MatchOptions
  matchesTransaction(text: string): boolean
}

// Where records come from, and how one is read, go together:
interface EmailEnrichmentProvider extends ProviderBase {
  readonly source: GmailSource        // { type: 'gmail', senders, searchHint? }
  parse(email: RawEmail): Promise<ParsedOrder | null>
}
interface ApiEnrichmentProvider extends ProviderBase {
  readonly source: ApiSource          // { type: 'api', credentials, fetch }
  parse(record: RawApiRecord): Promise<ParsedOrder | null>
}
interface BrowserEnrichmentProvider extends ProviderBase {
  readonly source: BrowserSource      // { type: 'browser', origin, openUrl, script }
  parse(record: RawApiRecord): Promise<ParsedOrder | null>
}
type EnrichmentProvider = EmailEnrichmentProvider | ApiEnrichmentProvider | BrowserEnrichmentProvider
```

| Field | Notes |
| --- | --- |
| `id` | Lower-case, no spaces. It is saved on every order and in each household's opt-in list, so renaming it orphans data. |
| `source` | Where the records come from. See [Sources and credentials](#sources-and-credentials). |
| `matchesTransaction(text)` | Receives the bank narration and merchant. True when it looks like a payment to this vendor, e.g. `/swiggy\|bundl\s*tech/i`. Look at real narrations: UPI shows the payee handle, cards show the legal entity (Zomato is "Eternal Limited"). Too broad attaches the wrong order. |
| `matchOptions` | Optional. See [Matching](#matching-an-order-to-a-transaction). |
| `parse(record)` | Returns a `ParsedOrder`, or `null` if this record is not an order. Never throw on a record you do not recognise. |

For an email provider, `parse` gets a `RawEmail`: `id`, `from`, `subject`, `receivedAt`, `html`, `text`, and `attachments` (each with `filename`, `mimeType` and `getData()`; the bytes are only downloaded when you call it). For an API provider it gets a `RawApiRecord`: `id`, `occurredAt` and `body` (the decoded response, whose shape only you know).

`ParsedOrder` is what you return:

| Field | Notes |
| --- | --- |
| `provider`, `category` | Your `id` and `category` |
| `externalOrderId` | The vendor's order or receipt number. It makes re-runs safe: an order is stored once per `(provider, externalOrderId)`. Required |
| `vendorName`, `vendorAddress` | Where it was bought: restaurant, store, station |
| `orderedAt` | Usually `email.receivedAt`, or the time in the API record |
| `items` | `{ name, quantity, amount }` where `amount` is the **line total**, or `null` if the email gives no price |
| `charges` | `{ label, amount, kind }`, kind `fee`, `tax`, `discount` or `other`. Discounts are **negative** |
| `totalPaid` | What the customer paid in all. The matcher compares it with the bank debit |
| `payments` | `{ method, amount }` per payment method, for a split bill (wallet + card). The matcher also tries each part. Use `[]` if unknown |
| `details` | Optional `{ label, value }` rows for anything that is not an item or charge |
| `sourceMessageId` | `email.id`, or `record.id` for an API record |
| `paymentGroup` | Optional. Orders of one provider with the same value may have been charged as one payment (Blinkit splits a cart across stores). Each is matched alone first; the ones that match nothing are then matched together as one combined order (`combineOrders`) |

## Sources and credentials

A **source** is where a provider's records come from. There are three kinds. Pick by how the vendor lets you reach the data: email if it sends order emails, an API if a server can call it with a key, a browser if only a logged-in browser can (a bot challenge in front of it, or a login with an OTP).

### Gmail source (email)

```ts
source: { type: 'gmail', senders: ['swiggy.in'], searchHint: 'subject:(order)' }
```

| Field | Notes |
| --- | --- |
| `senders` | The only mail the app reads for this vendor. Use the narrowest you can: `noreply@vendor.com`, or `vendor.com` if several addresses send orders. Matching is a substring test on the `From` header. |
| `searchHint` | Keeps marketing out of the search. It is only applied when every selected provider shares the same hint, so make it a safe, common one (`subject:(order)`). `parse()` must still reject non-orders, because the hint is only a filter. |

It needs no credentials of its own: it uses the Gmail accounts the household has connected. The app does the searching, so a provider has no fetch code.

### API source (the vendor's HTTP API)

```ts
source: {
  type: 'api',
  // What the household types in. The Connectors menu builds its form from this.
  credentials: [{ key: 'apiKey', label: 'API key', help: 'Under Account → Developer.' }],
  // Return the records in the range. Page through the API here.
  async fetch({ credentials, from, to, fetch }) {
    const res = await fetch(`https://api.vendor.test/v1/receipts?from=${day(from)}&to=${day(to)}`, {
      headers: { Authorization: `Bearer ${credentials['apiKey']}` },
    })
    if (res.status === 401 || res.status === 403) throw new CredentialsRejectedError()
    if (!res.ok) throw new Error(`Vendor answered ${res.status}`)
    const { receipts } = await res.json()
    return receipts.map((r) => ({ id: r.receiptId, occurredAt: new Date(r.issuedAt), body: r }))
  },
}
```

`packages/enrichers/examples/fuel-api.provider.ts` is a complete one, with paging. What to know:

- **`credentials`** lists the fields, each with `key` (how `fetch` reads it), `label`, and optionally `help`, `secret` (default true: shown as dots, never displayed again) and `optional`. An empty list means no credentials are needed.
- **`fetch`** is the only code that talks to the vendor. Use the `fetch` it is given, not the global one: it has a 20-second timeout. `from` and `to` are the range the user asked for, widened a few days each way because a payment posts after the order. Honour them, so a run does not pull a vendor's whole history.
- **Report a refused key** by throwing `CredentialsRejectedError` (from `@wridhy/enrichers`) on a 401 or 403. The app then marks the stored credentials `invalid`, tells the household to connect again, and stops calling the vendor until they do. Any other error is reported as "could not reach the vendor", and is retried on the next run.
- **Never put a credential in an error message or a log line.** Errors are written to the server log.
- **At most 500 records** per provider per run are kept.
- **Records are `{ id, occurredAt, body }`.** `id` should be the vendor's own stable id; it is stored as the order's source record id. `parse(record)` then reads `body`, exactly like an email provider reads an email.

### Browser source (the user's own browser)

```ts
source: {
  type: 'browser',
  origin: 'https://blinkit.com',            // the bookmark only works on this site
  openUrl: 'https://blinkit.com/account/orders',
  script: BLINKIT_BROWSER_SCRIPT,           // source text, run on the vendor's page
}
```

The server never calls the vendor. Connectors shows a "Sync <vendor>" **bookmark** to drag to the bookmarks bar (nothing is installed). On the vendor's site, logged in as usual, the user clicks it: it opens a Wridhy window, the user picks dates, and `script` runs **in the vendor's tab with the user's own session**. The records go to the Wridhy window by `postMessage` (each side checks the other's origin), and from there to `POST /v1/enrichment/providers/:id/push`. The server runs `parse()` and the shared match-and-store step, exactly as for any source.

- **`script`** is the body of an async function with one argument `args = { from, to, skip, progress }` (`from`/`to` are `YYYY-MM-DD`, inclusive; `skip` is the list of order ids Wridhy already has, to leave out without fetching their details; `progress(text)` shows a status line). It returns `[{ id, occurredAt, body }]` records, or `{ records, notice, skipped }` to also show the user a note (for example "stopped at the page cap") and a skipped count. Keep it **plain JavaScript in a string** (no backticks or `${`, it is embedded in a bookmark), do all fetching of the vendor in it, and **leave all interpretation to `parse()`**, where it is tested. Read the session from the page (its state, `localStorage`), never ask the user for a token. Be gentle: sequential requests, a short pause, a page cap. Throw an `Error` with a message the user can act on ("log in again").
- **`parse()`** is the same as for an API provider. `RawApiRecord.body` is whatever the script put there.
- **No credentials** are stored, so there is nothing to expire. Orders that match no transaction yet are stored and matched on the next sync.
- The automatic run after an import and the *Order details* backfill skip browser vendors (a browser has to be open): they report "synced from your browser".
- **Test the script** by running it with `new AsyncFunction('args', script)` against a fake `window`, `localStorage` and `fetch` (see `test/blinkit.test.ts`). Test `parse()` on records built in the vendor's real layout with made-up values.
- Worked example: `packages/enrichers/src/providers/blinkit.provider.ts`, with the analysis in [BLINKIT.md](./BLINKIT.md).
- **Writing one for a site that has no email and no API?** See [Enriching from a website](#enriching-from-a-website-no-email-no-api) below.

### How credentials are stored

A household connects an API vendor once; the values are shared by its members.

- They are saved in the `integration_credentials` table, one row per household and provider. The values are one JSON object, **encrypted** with AES-256-GCM using `ENCRYPTION_KEY` (or `BETTER_AUTH_SECRET`), the same key as Gmail tokens and PDF passwords. If that key changes, the values cannot be read: the next run reports them as not accepted, and the household has to enter them again (the `GET` still says `active` until then).
- They are **never sent to the browser**. The API answers only whether a vendor is connected, whether the credentials still work, and when they last synced.
- Only a household **admin** can connect or disconnect. Switching a vendor off does not delete its credentials; disconnecting does.
- The table follows the household rules: it is listed in `household-tables.ts`, and when a member leaves, their rows go to another member.

The API:

| Call | What |
| --- | --- |
| `GET /v1/enrichment/providers` | Each provider has `source` (`{ type: 'gmail', senders }` or `{ type: 'api', credentials: [fields] }`) and, for API vendors, `connection: { connected, status, lastSyncedAt }` |
| `PUT /v1/enrichment/providers/:id/credentials` | Body `{ values: { <key>: "…" } }`. Checks the values against the vendor's fields. Replaces earlier values and clears an `invalid` mark |
| `DELETE /v1/enrichment/providers/:id/credentials` | Forgets the values |

> The Connectors screen shows an API vendor's switch and whether it is connected, but it has **no form to enter credentials yet**: no API provider ships, so there was nothing to design it against. The fields a vendor declares are in the `GET` response, so the form can be drawn from them; until it exists, use the `PUT` above.

### What a run does with sources

For the vendors a household switched on, the app asks each kind of source for records, parses them, and from then on treats every order alike: de-duplicate by `(provider, externalOrderId)`, match to a transaction, store. One vendor failing does not stop the others. The result lists `problems`, one per vendor that could not be read, with a reason: `NOT_CONNECTED` (no mailbox or no credentials), `CREDENTIALS_REJECTED`, or `FETCH_FAILED`. If **every** switched-on vendor is not connected, the run is refused with `NO_MAILBOX` or `NO_CREDENTIALS` instead.

### Adding a new kind of source

Two kinds exist because they are the two that have been needed. A third (say, a file the household uploads, or an SMS feed) is a small, separate change:

1. In `packages/enrichers/src/types.ts`, add the source's description to the `EnrichmentSource` union (and a provider interface that pairs it with its `parse`).
2. In `apps/api/src/services/enrichment-sources/`, add a runner that returns a `SourceOutcome` (orders, counts, problems).
3. In `enrichment.service.ts`, group the new providers and call the runner. The type-checker points to the spot: an unhandled kind does not compile.

Nothing after parsing changes, and no existing provider does.

## Writing `parse()`

Order emails are HTML tables. `htmlToLines(html)` flattens one to a list of trimmed, non-empty text lines. **Every table cell and block element ends a line**, so a "label | amount" row becomes two neighbouring lines:

```
Soft Shell Taco - Mexican Chicken x2
₹290
Cheesy Dip x2
₹98
```

That makes parsers short and robust to styling changes. Dump the lines for a real email first, then write against them:

```bash
pnpm --filter @wridhy/enrichers try swiggy ../../.for_agents/swiggy/order.eml --lines
```

Helpers (all exported from `@wridhy/enrichers`):

- `htmlToLines(html)`: described above. Decodes entities like `&#8377;` (₹).
- `parseMoney('₹1,234.50' | '- ₹149.99' | 'Rs. 20')` returns a number, or `null` if the text is not an amount.
- `pdfToText(bytes)` returns the text of a PDF, or `null`. Use it when the numbers are in an attachment.

**Locate by labels, not positions.** Find the line `BILL DETAILS`, the line after `Order ID:`. Templates add and drop banner lines, so a fixed index breaks while a label survives.

**Attachments.** Zomato's email body has no prices; the restaurant invoice PDF does:

```ts
const invoice = email.attachments.find((a) => /^order_invoice/i.test(a.filename))
const text = invoice ? await pdfToText(await invoice.getData()) : null
```

Treat the attachment as a bonus: if it is missing or unreadable, still return what the body gave you.

**Be strict about what is an order.** Return `null` unless you found the order id, a total and at least one item. A half-parsed order is worse than none, because it gets attached to a transaction.

**What a vendor sends that you do not model** (delivery fees on a separate invoice, a loyalty discount) can go in one `charges` entry for the remainder. Zomato does this: `totalPaid` minus the sum of its items becomes "Delivery, fees & other charges".

## Matching an order to a transaction

`matchOrders` pairs each order with at most one bank debit, best pair first, and each transaction takes at most one order. A transaction is a candidate when:

1. it is a **debit**, and `matchesTransaction(description + merchant)` is true;
2. its amount equals `totalPaid` (or any single `payments[].amount`) within `amountTolerance` (default ₹1);
3. its date is from `daysBefore` days before to `daysAfter` days after the order (defaults 1 and 4, since card payments post late).

A match is `high` confidence when the amount is exact, it is within a day and nothing else ties; otherwise it is `low` and the popover tells the user to check it. Orders that match nothing are saved unmatched and picked up by a later run.

Override the window per provider with `matchOptions`, e.g. fuel is paid at the pump so `matchOptions: { daysAfter: 1 }`, while a marketplace that charges on dispatch may need `{ daysAfter: 10 }`.

## Worked example: a fuel receipt

`packages/enrichers/examples/fuel-station.provider.ts` is a full provider for a made-up vendor in a **new category**, `vehicles`, with a sample email in `examples/fixtures/example-fuel-receipt.eml`. It is unregistered, so it never shows in the app. Run it:

```bash
pnpm --filter @wridhy/enrichers try examples/fuel-station.provider.ts examples/fixtures/example-fuel-receipt.eml
```

The email flattens to these lines:

```
Example Fuel Co
Receipt
Station: MG Road, Bengaluru
Receipt No:
EF-20261105-00421
Vehicle:
KA01AB1234
Petrol (Premium)
18.42 L @ ₹104.50
₹1,924.89
GST
₹0.11
Total paid
₹1,925.00
Paid via UPI
```

The core of the provider:

```ts
export const exampleFuelProvider: EmailEnrichmentProvider = {
  id: 'examplefuel',
  displayName: 'Example Fuel Co',
  category: 'vehicles',                 // needs an entry in categories.ts
  source: { type: 'gmail', senders: ['examplefuel.test'], searchHint: 'subject:(receipt)' },
  matchesTransaction: (text) => /example\s*fuel/i.test(text),
  matchOptions: { daysAfter: 1 },       // paid at the pump

  async parse(email) {
    if (!email.html) return null
    const lines = htmlToLines(email.html)

    const receiptNo = after(lines, /^receipt no:?$/i)           // the line after the label
    const total = parseMoney(after(lines, /^total paid$/i) ?? '')
    if (!receiptNo || total === null) return null               // not a receipt

    const fuelIdx = lines.findIndex((l) => /^(petrol|diesel)\b/i.test(l))
    if (fuelIdx < 0) return null
    const qty = lines[fuelIdx + 1]?.match(/^([\d.]+)\s*L\s*@\s*(.+)$/i)

    return {
      provider: 'examplefuel', category: 'vehicles',
      externalOrderId: receiptNo,
      vendorName: 'Example Fuel Co',
      items: [{ name: lines[fuelIdx]!, quantity: 1, amount: parseMoney(lines[fuelIdx + 2] ?? '') }],
      charges: [{ label: 'GST', amount: 0.11, kind: 'tax' }],
      totalPaid: total,
      payments: [{ method: 'UPI', amount: total }],
      details: [                                                // neither item nor charge
        { label: 'Vehicle', value: 'KA01AB1234' },
        { label: 'Quantity', value: `${qty![1]} L` },
        { label: 'Rate', value: `${qty![2]} / L` },
      ],
      // …address, orderedAt, currency, sourceMessageId (see the file for the full version)
    }
  },
}
```

To turn it into a real provider: copy it to `src/providers/`, replace the sender, patterns and layout with your vendor's, add a `vehicles` entry to `categories.ts`, and register it in `registry.ts`.

### The same vendor through an API

`examples/fuel-api.provider.ts` is the same vendor, read from a made-up API instead of email, with a sample record in `examples/fixtures/example-fuel-api-receipt.json`. Only the source and the first lines of `parse` differ; the `ParsedOrder` it returns is built the same way, and matching and storage are untouched:

```ts
export const exampleFuelApiProvider: ApiEnrichmentProvider = {
  id: 'examplefuel-api',
  displayName: 'Example Fuel Co (API)',
  category: 'vehicles',
  source: {
    type: 'api',
    credentials: [{ key: 'apiKey', label: 'API key', help: 'Find it under Account → Developer.' }],
    fetch: fetchReceipts,                // pages through GET /receipts with `Bearer <apiKey>`
  },
  matchesTransaction: (text) => /example\s*fuel/i.test(text),

  async parse(record) {
    const r = record.body as { receiptId?: string; total?: number; /* … */ } | null
    if (!r?.receiptId || typeof r.total !== 'number') return null   // not a receipt
    return { provider: 'examplefuel-api', externalOrderId: r.receiptId, totalPaid: r.total, /* … */
             sourceMessageId: record.id }
  },
}
```

## Try it, test it

**Try it** on saved emails, before registering anything:

```bash
# <provider> is a registered id, or a path to a provider file. Paths are relative to packages/enrichers
pnpm --filter @wridhy/enrichers try <provider> <file.eml> [more.eml …] [--lines]     # email providers
pnpm --filter @wridhy/enrichers try <provider> <file.json> [more.json …]             # API providers
```

For an email it prints the sender, subject and attachments, the parsed order as JSON (or `null` if the provider skipped it), and warns if the sender is not in the source's `senders`. `--lines` also prints the numbered text lines your parser sees. For an API provider the `.json` file is one record's response body, and it prints the parsed order. **`try` never calls an API**: it only runs `parse`, so test `source.fetch` separately with a fake `fetch` (see `test/examples.test.ts`). With no arguments it lists registered providers and their source.

Check, against the real email, that:

- every item, quantity and price is right, and items plus charges add up to `totalPaid`;
- discounts are negative, "free" is `0`;
- an unrelated email from the same sender (a promo, a delivery update), or an unrelated API record, returns `null`.

**Test it.** Add `test/<vendor>.test.ts` (run with `pnpm --filter @wridhy/enrichers test`). Build the email from an **anonymised copy** of the real layout: keep the structure and labels, replace names, addresses and order ids with made-up ones. `test/providers.test.ts` does this for Swiggy and Zomato, and `test/examples.test.ts` shows loading an `.eml` fixture with `parseEml` from `@wridhy/enrichers/dev`. Test at least: a normal order, a split or discounted bill if the vendor has them, and a non-order email returning `null`. For an API provider, also test `source.fetch` with a fake `fetch` that returns pages, and one that returns 401 (expect `CredentialsRejectedError`); `test/examples.test.ts` does both.

## Pitfalls

- **Privacy.** Real emails and PDFs hold names, addresses and payment details. Keep them in `.for_agents/` (untracked). Anything committed (fixtures, tests, docs) must be made up.
- **Do not throw** on unfamiliar emails. Return `null`.
- **Amounts are numbers** (rupees, not paise, not strings). Use `parseMoney`.
- **`id` is forever.** It is stored with every order and opt-in.
- **Narrow `senders` and `matchesTransaction`.** They decide whose mail is read and which transactions get an order attached. An API provider has no `senders`, so `matchesTransaction` and the fetch range are all that limit it.
- **Templates differ within one vendor.** Swiggy restaurant orders and Instamart are different layouts. Cover what you have samples for and return `null` for the rest, rather than guessing.
- **One email, one order.** If a vendor bundles several orders in one email, parse the first and note the limit in a comment, or open an issue about supporting several.
- **Scope today.** Orders come from Gmail, a vendor's HTTP API or the user's browser, in INR. API credentials are static values the household types in (a key, a token): there is no OAuth flow for API vendors, so a vendor whose API needs one (a user signing in and approving) needs that built first. A new kind of source is a [small, separate change](#adding-a-new-kind-of-source); another currency means extending `ParsedOrder`. A browser source is a manual sync (the user clicks the bookmark), it needs pop-ups allowed for the vendor's site, and a changed `script` needs the bookmark dragged again.
- **Do not leak credentials.** Never put a key in an error message, a log line, or the `body` you return. Keep real keys out of tests and fixtures; use made-up ones.
- **Behind the scenes** the app stores `items`, `charges` and `details` as JSON, so a provider can add detail without a database change.

## Ask an AI agent to write it

You do not have to write the provider yourself. Give an agent the data and this guide.

### 1. Gather the data

Put these in `.for_agents/<vendor>/` (it is untracked, so nothing there is committed):

- **Two or three order emails** as `.eml` (or API response bodies as `.json`), including different cases if you can: a discount, several items, a split payment, an order with a PDF. Gmail: open the email, ⋮ → *Download message*.
- **The PDF invoices**, if the vendor attaches them (they are inside the `.eml` too).
- **A bank narration** of a payment to the vendor, as it appears in your statement (e.g. `UPI-EXAMPLEFUEL-examplefuel@bank-1234`), and the amount and date of that payment next to the matching email.
- **The category**: an existing one (`food`), or the name, label and icon for a new one.

### 2. Paste this prompt

Replace the `<…>` parts:

````text
Write a new enrichment provider for the Wridhy app.

Read first, and follow exactly: docs/customization/enrichers.md
Use as the pattern: packages/enrichers/examples/fuel-station.provider.ts (email) or
packages/enrichers/examples/fuel-api.provider.ts (API), and the Swiggy/Zomato providers
in packages/enrichers/src/providers/.

Vendor: <name, e.g. Uber Eats>
Category: <existing id such as "food", or a NEW one: id, label, description, lucide icon name>
Source: <"email": sender(s) of the order emails, e.g. noreply@ubereats.com
         or "api": the endpoint(s), how it authenticates, and what the credential is called (key, token…)>
Sample data is in .for_agents/<vendor>/ (real emails or API responses, so keep it out of anything you commit):
  <list the files and what each shows, e.g. "order-discount.eml has a coupon">
A bank narration for a payment to this vendor: "<narration>". It was <amount> on <date>,
for the email <file>.

Do this:
1. Run `pnpm --filter @wridhy/enrichers try <provider-path> <sample> --lines` on each sample (for an email, --lines shows the text lines), then write
   packages/enrichers/src/providers/<vendor>.provider.ts. Find values by their labels, not by position.
2. Register it in src/registry.ts. If the category is new, add it to src/categories.ts.
3. Run `try` on every sample until the order, items, prices, charges and total are exactly right
   and items plus charges add up to the total. An unrelated email from the same sender must return null.
4. Add packages/enrichers/test/<vendor>.test.ts built from ANONYMISED copies of the layout
   (made-up names, addresses and order ids). Do not copy anything real into it. For an API source, also test
   `source.fetch` with a fake `fetch` (paging, and a 401 giving CredentialsRejectedError). Never call the real API.
5. Run `pnpm --filter @wridhy/enrichers test` and `pnpm type-check`. Both must pass.

Rules: never throw on an unfamiliar email or record, return null. Never put a credential in an error or log. Amounts are numbers in rupees. Discounts are
negative. Do not edit anything outside packages/enrichers unless the guide says to. Never commit or
quote real emails, names, addresses or order ids. If a sample does not contain something you need
(for example how a split payment looks), say so and ask me instead of guessing.

When done, tell me: what the provider reads, what it skips, and what I should check by eye.
````

### 3. Check the result

- Run `try` on your own emails and compare against the email by eye.
- Open `git diff` for files in `packages/enrichers` only, and make sure no real names, addresses or order ids ended up in tests.
- Switch the vendor on in Settings → Connectors, run **Order details** on a range that includes a known order, and open its (i).

## Enriching from a website (no email, no API)

Some vendors send no order email and offer no API, but show your orders when you are logged in on their site (quick-commerce and grocery apps are typical). You can still enrich from them: the vendor's own pages already call a private JSON API with your session, so a **browser source** makes the same calls from your tab. Blinkit is the worked example ([BLINKIT.md](./BLINKIT.md)).

You do not need to read the vendor's code. The method is: **record a HAR, give it to an AI agent, check the result.**

### 1. Record a HAR of one real session

A HAR is a file the browser writes with every network request a page made, and its responses. Use a browser on a computer:

1. Open the vendor's site in a fresh tab. Open DevTools (F12 or ⌥⌘I) → **Network**. Tick **Preserve log**. Filter by **Fetch/XHR**.
2. Log in as you normally would, go to the page that lists your past orders, and **scroll until two or three pages have loaded** (so the agent can see how paging works).
3. Open **one order** (and, if you can, a small one and a big one, one with a discount, one cancelled or returned, and one the vendor split into several deliveries). Each is a different response.
4. Right-click the request list → **Save all as HAR with content**. Put the file in `.for_agents/<vendor>/` (one HAR per case is easier to read than one huge one).
5. Note from your bank statement: **the narration** of one payment to the vendor, its amount and date, and which order it was.

> **A HAR holds your login.** It contains your access token, phone number, address and card digits, in plain text. Keep it in `.for_agents/` (untracked), never commit, paste or share it, and **log out of the vendor's site afterwards** so the token dies. Anything the agent writes into code, tests or docs must use made-up values.

### 2. Ask the agent to analyse it

Ask the agent to read the HAR and write down, before any code (in `docs/customization/<VENDOR>.md`, like BLINKIT.md):

- **Login and auth:** what identifies the user on each request (a header, a cookie), and where the page keeps it (`window` state, `localStorage`). The script will read it from the page. It must never ask the user for a token.
- **The order list:** URL, method, body, how the next page is asked for (a cursor or page number), how many per page, newest first or not, and **how dates are written** (does the date have a year? a time zone?).
- **One order's details:** URL, how it is addressed (order id, cart id), where the items, quantities, prices, charges and the paid total are, and whether items plus charges add up to the total.
- **Statuses:** which orders are real purchases (delivered) and which are not (cancelled, returned, pending).
- **Splits:** can one payment cover several orders? Which field ties them together?
- **What is not in the HAR:** anything it had to guess. Those are the things you check by hand.

Read this analysis yourself before going on. It is much cheaper to correct than code.

### 3. Have it write the three pieces

| Piece | Where | Job |
| --- | --- | --- |
| Script | `src/providers/<vendor>.browser-script.ts` | Runs in the vendor's tab. **Fetches only**: pages the list, filters to `from`..`to`, fetches the details, returns raw records |
| Provider | `src/providers/<vendor>.provider.ts` | `parse(record)` turns a record into items, charges and total. `matchesTransaction` recognises the bank narration. `source: { type: 'browser', origin, openUrl, script }` |
| Tests | `test/<vendor>.test.ts` | Fake `fetch` and `window` for the script, made-up records for `parse()` |

Rules that keep it safe and testable:

- **Script is plain JavaScript in a string** (no backticks or `${`): it is embedded in a bookmark. Look at `blinkit.browser-script.ts` for the pattern, and comment it well.
- **The script collects, `parse()` interprets.** Put the vendor's raw responses in `body` and read them in `parse()`, where `try` and tests can reach them.
- **Be gentle:** one request at a time, a short pause, a page cap, and a `notice` when the cap stops the walk before `from`.
- **Honour `args.skip`:** do not fetch details for ids in it. It is what makes a second sync fast.
- **Fail with a message the user can act on** ("log in to <vendor> and try again"). Skip an order whose details fail rather than losing the batch.
- **Handle dates carefully.** If the list gives dates without a year, work the year out from the list's order. Convert in the vendor's time zone, not the browser's.
- **Several orders, one payment?** Set `paymentGroup` in `parse()` to the shared id. Wridhy matches each order alone first, then merges the unmatched ones of a group and matches them as one payment.
- **Register** the provider in `registry.ts` and add a category if needed, as in the other sections.

### 4. Give the agent this prompt

````text
Write a new browser-source enrichment provider for the Wridhy app.

Read first, and follow exactly: docs/customization/enrichers.md (especially "Browser source"
and "Enriching from a website"). Pattern to copy: packages/enrichers/src/providers/blinkit.provider.ts,
blinkit.browser-script.ts, test/blinkit.test.ts, and the analysis in docs/customization/BLINKIT.md.

Vendor: <name>      Site: <https://origin, no path>     Orders page: <URL>
Category: <existing id, or a NEW one: id, label, description, lucide icon name>
HAR files are in .for_agents/<vendor>/ (they hold my live login: never copy anything from them
into code, tests or docs, and never send requests to the vendor yourself):
  <file> - <what it shows, e.g. "login + 3 pages of order history", "one order with a discount">
Bank narration of a payment to this vendor: "<narration>", <amount> on <date>, for order <id>.

Do this:
1. Analyse the HAR and write docs/customization/<VENDOR>.md first: auth, list, details, statuses,
   splits, and what you could NOT confirm. Stop and show me if something is unclear.
2. Write the script, the provider, and register them.
3. Check against the real HAR responses in a scratch script outside the repo: every real order
   must parse, items plus charges must equal the paid total, dates must come out right.
4. Write tests from MADE-UP data in the same shape: parse (normal, discounted, list-only,
   cancelled -> null), the script with a fake fetch (paging, date range, year rollover, logged out,
   a failing detail call, args.skip), and matchesTransaction on the narration.
5. Run `pnpm --filter @wridhy/enrichers test`, `pnpm type-check`, and lint. All must pass.

Rules: never throw in parse(), return null. Amounts are numbers in rupees, discounts negative.
Never add a Cloudflare or bot-check workaround: if the vendor blocks plain requests, that is
exactly why this runs in the user's own tab. Do not edit anything outside packages/enrichers
and docs unless the guide says to. Never commit.

When done, tell me what is verified against the HAR and what is NOT (I will test it live).
````

### 5. Try it live

Tests prove the code, not the site. Then:

1. Switch the vendor on in Settings → Connectors, and **drag the bookmark** to the bookmarks bar (again after any change to the script).
2. Log in to the vendor's site, click the bookmark, allow the pop-up, choose a short range that includes a payment you can find in your transactions, and start.
3. Open that transaction's (i): check items, charges and total against the vendor's own order page.
4. Click again: already-synced orders should be skipped.

If a field is wrong, save a fresh HAR (or the one response) of that case into `.for_agents/<vendor>/`, give it to the agent with what you saw, and ask it to fix `parse()` and add a made-up test for it.

### If you write it by hand

The steps are the same without the agent: read the HAR in the Network tab (or `jq`), find the list and detail requests, then copy the Blinkit script and provider and change the URLs, the header names and `parse()`. Develop `parse()` against saved responses first (`pnpm --filter @wridhy/enrichers try`), and the script last.
