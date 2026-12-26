// ─── Input: one record from a source ─────────────────────────────────────────
// A source fetches records; a provider's `parse` reads one record. What a record
// looks like depends on the source: an email for Gmail, a JSON body for an API.

export interface EmailAttachment {
  filename: string
  mimeType: string
  /** Loads the attachment bytes. Only called when a provider needs it. */
  getData(): Promise<Uint8Array>
}

export interface RawEmail {
  /** Id of the message in its source mailbox (Gmail message id) */
  id: string
  /** Raw `From` header, e.g. `Swiggy <noreply@swiggy.in>` */
  from: string
  subject: string
  receivedAt: Date
  html: string | null
  text: string | null
  attachments: EmailAttachment[]
}

/** One item returned by an API source, ready for the provider to read. */
export interface RawApiRecord {
  /** Stable id of the record at the vendor, e.g. the order id. Stored with the order. */
  id: string
  /** When the vendor says it happened. Used as the order time when the body has none */
  occurredAt: Date
  /** The decoded response body (usually JSON). The provider knows its shape. */
  body: unknown
}

// ─── Output: a normalized order, whichever vendor it came from ───────────────

/** A kind of vendor, such as food delivery. It becomes a menu under Settings → Connectors. */
export interface EnrichmentCategoryDef {
  /** Stable id a provider points to with `category`, e.g. `food` */
  id: string
  /** Menu name, e.g. "Food Delivery Orders" */
  label: string
  /** One or two sentences shown at the top of the menu */
  description: string
  /** Name of a lucide icon, in kebab-case, e.g. `utensils-crossed`. Must be listed in the web app's `connector-sections.tsx`. */
  icon: string
}

export interface OrderItem {
  name: string
  quantity: number
  /** Line total as billed, when the source states it */
  amount: number | null
}

export interface OrderCharge {
  label: string
  /** Negative for discounts */
  amount: number
  kind: 'fee' | 'tax' | 'discount' | 'other'
}

export interface OrderPayment {
  method: string
  amount: number
}

/** A labelled fact that has no place in the items and charges, e.g. `Vehicle: KA01AB1234`. */
export interface OrderDetail {
  label: string
  value: string
}

export interface ParsedOrder {
  provider: string
  /** Id of one of the registered categories */
  category: string
  externalOrderId: string
  /** Restaurant / store the order was placed with */
  vendorName: string
  vendorAddress: string | null
  orderedAt: Date
  items: OrderItem[]
  charges: OrderCharge[]
  /** What the customer paid in all */
  totalPaid: number
  /** Split by payment method, when the email states it */
  payments: OrderPayment[]
  currency: 'INR'
  /**
   * Anything else worth showing that is not an item or a charge: a vehicle number,
   * litres of fuel, a delivery status. Shown as label/value rows. Optional.
   */
  details?: OrderDetail[]
  /** Id of the record this was read from: `email.id` for Gmail, `record.id` for an API */
  sourceMessageId: string
  /**
   * Set when the vendor may charge several of its orders as ONE payment (Blinkit splits a cart
   * across stores but can take a single debit). Orders of one provider with the same value are
   * first matched one by one; the ones that match nothing are then matched together, as one
   * order with their items and total added up. Optional.
   */
  paymentGroup?: string
}

/** How close an order and a bank transaction must be to count as the same purchase. */
export interface MatchOptions {
  /** Amounts this close (in rupees) count as equal, to absorb rounding. Default 1 */
  amountTolerance?: number
  /** How many days before the order a transaction may be dated. Default 1 */
  daysBefore?: number
  /** How many days after the order a transaction may be dated. Default 4 (card postings lag) */
  daysAfter?: number
}

// ─── Sources: where records come from ────────────────────────────────────────
// A source is described by data (what to look for, what credentials it needs) and
// run by the app (`apps/api/src/services/enrichment-sources/`). Only an API source
// carries code, because no two vendor APIs look alike.

/** Reads the vendor's emails from the household's connected Gmail. Needs no credentials of its own. */
export interface GmailSource {
  readonly type: 'gmail'
  /** Sender domains or addresses to search for, e.g. `swiggy.in`. Keep them tight: this is all the mail the app reads. */
  readonly senders: readonly string[]
  /** Extra Gmail search terms that keep marketing mail out, e.g. `subject:(order)` */
  readonly searchHint?: string
}

/** One value the household types in to connect a source, e.g. an API key. */
export interface CredentialField {
  /** Key of the value in `ApiFetchContext.credentials`, e.g. `apiKey` */
  readonly key: string
  /** Label of the input, e.g. "API key" */
  readonly label: string
  /** Hide the value while typing and never show it again. Default true: opt out for things like a username. */
  readonly secret?: boolean
  /** One line of help, e.g. where to find the value */
  readonly help?: string
  /** Allow the field to be left empty. Default false */
  readonly optional?: boolean
}

export interface ApiFetchContext {
  /** The household's stored values, by `CredentialField.key`. Only present fields are set. */
  readonly credentials: Readonly<Record<string, string>>
  /** Wanted range, inclusive. The app asks a little wider than the user did, as payments post late. */
  readonly from: Date
  readonly to: Date
  /**
   * Use this instead of the global `fetch`: it has a timeout, and tests replace it.
   * Throw `CredentialsRejectedError` on a 401/403 so the household is told to reconnect.
   */
  readonly fetch: typeof fetch
}

/** Calls the vendor's HTTP API with credentials the household stored. */
export interface ApiSource {
  readonly type: 'api'
  /** What the household must provide. The Connectors menu builds its form from this. */
  readonly credentials: readonly CredentialField[]
  /** Returns the records in the range. Page through the API here; the app caps what it keeps. */
  fetch(ctx: ApiFetchContext): Promise<RawApiRecord[]>
}

/**
 * Records the household's own browser fetches. For vendors whose API only answers a real
 * browser session (a bot challenge in front of it, a login the server cannot do). The
 * household drags a bookmark from Connectors to their bookmarks bar and clicks it while
 * on the vendor's site; `script` then runs in that page with the visitor's own session,
 * and the records go to Wridhy through the user's browser. The server never calls the vendor.
 */
export interface BrowserSource {
  readonly type: 'browser'
  /** The vendor's site, e.g. `https://blinkit.com`. The bookmark only works on this origin. */
  readonly origin: string
  /** Where to send the user to log in or reach their orders, shown as a link next to the bookmark */
  readonly openUrl: string
  /**
   * Source text of an async function body that runs on the vendor's page. It receives one
   * argument, `{ from, to, progress }` (`from`/`to` are `YYYY-MM-DD`, inclusive; `progress(text)`
   * shows a status line), and returns an array of `{ id, occurredAt, body }` records. It must
   * not hold credentials or send anything anywhere itself: the wrapper delivers the result.
   * It may instead return `{ records, notice, skipped }`, where `notice` is a sentence shown to the user next to the
   * result (for example that it could not read as far back as asked) and `skipped` how many orders it left out.
   */
  readonly script: string
}

export type EnrichmentSource = GmailSource | ApiSource | BrowserSource

/** Thrown by an API source when the vendor refuses the stored credentials (expired, revoked, wrong). */
export class CredentialsRejectedError extends Error {
  constructor(message = 'The vendor rejected the stored credentials.') {
    super(message)
    this.name = 'CredentialsRejectedError'
  }
}

// ─── A vendor integration ────────────────────────────────────────────────────
// Three parts, each separate: where records come from (`source`), how a record
// becomes an order (`parse`), and which bank rows it pays for (`matchesTransaction`).

interface ProviderBase {
  /** Stable id stored in the database and in the household's opt-in list */
  readonly id: string
  readonly displayName: string
  /** Id of a category in `categories.ts`. An unknown id is refused when the app starts */
  readonly category: string
  /** Override the default matching window, e.g. when a vendor's charges post late */
  readonly matchOptions?: MatchOptions
  /** Tells whether a bank narration / merchant looks like a payment to this vendor */
  matchesTransaction(text: string): boolean
}

/** A vendor whose order emails are read from Gmail. */
export interface EmailEnrichmentProvider extends ProviderBase {
  readonly source: GmailSource
  /**
   * Reads one email. Returns null when it is not an order (marketing, a different
   * template) so the caller can skip it. Must not throw on unfamiliar emails.
   */
  parse(email: RawEmail): Promise<ParsedOrder | null>
}

/** A vendor whose orders are fetched from its HTTP API. */
export interface ApiEnrichmentProvider extends ProviderBase {
  readonly source: ApiSource
  /** Reads one record from `source.fetch`. Returns null to skip it. Must not throw on unfamiliar records. */
  parse(record: RawApiRecord): Promise<ParsedOrder | null>
}

/** A vendor whose orders are fetched by the household's browser, on the vendor's own page. */
export interface BrowserEnrichmentProvider extends ProviderBase {
  readonly source: BrowserSource
  /** Reads one record `source.script` returned. Returns null to skip it. Must not throw on unfamiliar records. */
  parse(record: RawApiRecord): Promise<ParsedOrder | null>
}

export type EnrichmentProvider = EmailEnrichmentProvider | ApiEnrichmentProvider | BrowserEnrichmentProvider

export const isEmailProvider = (p: EnrichmentProvider): p is EmailEnrichmentProvider => p.source.type === 'gmail'
export const isApiProvider = (p: EnrichmentProvider): p is ApiEnrichmentProvider => p.source.type === 'api'
export const isBrowserProvider = (p: EnrichmentProvider): p is BrowserEnrichmentProvider => p.source.type === 'browser'
