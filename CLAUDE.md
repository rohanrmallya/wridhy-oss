# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

### Development

```bash
# Install dependencies (from root)
pnpm install

# Start both web (port 3000) and API (port 3001) concurrently
pnpm dev

# Kill zombie processes if ports are occupied
lsof -ti :3000,3001 | xargs kill -9
```

### Database

```bash
# Start local PostgreSQL
docker-compose up -d

# Push Drizzle schema to DB (after schema changes)
# Note: interactive — use arrow keys + Enter to confirm, or pipe: yes | <cmd>
pnpm --filter @wridhy/db exec drizzle-kit push

# Run demo database seed (verified user, Rori & Pran, transactions, statements, net worth, salary, taxes)
pnpm --filter @wridhy/db run db:seed-demo
```

### Building & Linting

```bash
# Build all packages and apps (self-hosted/PostgreSQL mode)
pnpm build

# Build single standalone binary (SQLite embedded, zero-setup for non-tech users)
pnpm run build:binary

# Cross-compile standalone binary for macOS, Linux, and Windows
pnpm run build:binary:all

# Type-check all
pnpm type-check

# Lint all
pnpm lint

# Run for a specific app/package only
pnpm --filter @wridhy/api lint
pnpm --filter web lint
```

### Running the API in isolation

```bash
# Dev mode (tsx watch)
pnpm --filter @wridhy/api dev
```

## Architecture

### Monorepo Structure

Turborepo + pnpm workspaces. Three apps and five packages:

- **`apps/api`** — Hono.js REST API on Node.js (port 3001). Entry point: `src/index.ts`.
- **`apps/web`** — Next.js 16 App Router frontend (port 3000). Uses Tailwind CSS v4 + shadcn/ui.
- **`apps/landing`** — Standalone static landing page (port 3002). Pure Next.js static export (`output: 'export'`), zero backend dependencies, deployable directly to Vercel/Cloudflare Pages.
- **`packages/db`** — Drizzle ORM schema + PostgreSQL client. The single source of truth for all table definitions and relations. Exported as `@wridhy/db`.
- **`packages/types`** — Shared Zod schemas and inferred TypeScript types used across `api` and `web`.
- **`packages/parsers`** — Bank statement parsers. Each bank implements `BankParser` (see `base.parser.ts`) and is registered via `parser-registry.ts`. Currently supports ICICI savings (CSV/XLS/PDF) and ICICI credit card.
- **`packages/enrichers`** — Vendor order enrichment. Each provider (Swiggy, Zomato…) has a `source` (where its records come from: `gmail` emails, an `api` the vendor exposes, or a `browser` bookmark that reads the vendor's site in the user's own tab: Blinkit), a `parse()` (record → order) and a `matchesTransaction()`, and adds items and bill details to the matching bank transaction. Providers are listed in `registry.ts` and grouped into categories in `categories.ts`, which become menus in Settings → Connectors. See `docs/customization/enrichers.md`.
- **`packages/holdings`** — Holdings sources that keep Net Worth up to date: the CDSL CAS (mutual funds, a PDF in the mailbox) and Zerodha (stocks, a broker API with a daily sign-in). A provider owns its whole flow: it declares its credentials and the words the screens show (consent text, setup help, login step) and implements `sync(ctx)` for one person, so no screen or service knows a source by name. The package also holds asset matching and the rule that a source covering everything under a PAN cannot be combined with another source of the same asset class. Run by the generic runner in `apps/api/src/services/holdings.service.ts`, exposed at `/v1/holdings`. See `docs/customization/holdings.md`.
- **`packages/rules-engine`** — Pure isomorphic categorization logic. The `categorize()` function applies the household's own rules → default rules → merchant dictionary → default, in that priority order.
- **`packages/utils`** — Shared utilities: `cn()` for Tailwind class merging, currency formatters, color assignment, string hashers.

### API (`apps/api`)

All routes live in `src/routes/` and are versioned under `/v1/`. Every route file exports a single `Hono` app instance that is mounted in `src/index.ts`.

**Auth pattern:** All protected routes apply `authMiddleware` from `src/middleware/auth.ts`. This middleware calls Better Auth's `auth.api.getSession()`, verifies email is confirmed, and sets `c.get('userId')`, `c.get('householdId')`, `c.get('memberOwnerId')` and `c.get('householdRole')` for downstream handlers.

**Data isolation:** shared financial data belongs to a household. Routes scope queries with `eq(table.householdId, householdId)` and set both `householdId` and `userId` on insert (`userId` only records who entered the row). There are no rows shared between households: each gets its own copy of the default categories and rules when it is created (`packages/db/src/defaults.ts`), so validate any client-supplied `categoryId` against the household (`apps/api/src/lib/categories.ts`). Only logins, sessions and Gmail connections are scoped by `userId`. Provisioning, joining, leaving and account deletion live in `packages/db/src/household.ts`; a new household-scoped table must be listed there and in `household-tables.ts`.

**Response envelope:** All routes return `{ success: true, data: ... }` on success and `{ success: false, error: { code, message } }` on error. The `apiClient` in the frontend (`apps/web/lib/api.ts`) relies on this shape.

**Statement upload pipeline:** `POST /v1/statements/upload` orchestrates the full ingestion flow:

1. `@wridhy/parsers` parses the file buffer into `ParsedTransaction[]`
2. `@wridhy/rules-engine`'s `categorize()` auto-assigns a category to each transaction
3. A `dedupHash` (sha256 of `accountId|date|amount|description`) prevents duplicate imports via `onConflictDoNothing`
4. Everything is wrapped in a single DB transaction

### Frontend (`apps/web`)

**Route groups:**

- `(auth)` — Login/signup pages, no sidebar
- `(app)` — All authenticated pages with sidebar + layout guard. The layout performs a server-side session check and redirects to `/login` if unauthenticated.

**Auth:** `getServerSession()` in `lib/auth.server.ts` fetches the session from the API using forwarded cookies. Client-side auth uses `better-auth`'s client from `lib/auth.client.ts`. The Next.js middleware (`middleware.ts`) does a lightweight cookie presence check for fast redirects.

**API calls:** All client-side data fetching goes through `lib/api.ts`'s `apiClient.fetch()`, which includes credentials and handles the `EMAIL_NOT_VERIFIED` 403 redirect automatically.

**State:** Zustand stores live in `lib/store/`. `transactions.store.ts` manages the transaction list state for the transactions page. `ui.store.ts` manages sidebar collapse state.

**Component structure:** Feature-specific components live under `components/<feature>/` (e.g., `components/transactions/`, `components/statements/`, `components/networth/`). Shared UI primitives (shadcn-based) are in `components/ui/`. Layout components (Sidebar, LayoutWrapper) are in `components/layout/`.

### Database Schema Key Concepts

Schema files in `packages/db/src/`:

- `schema.ts` — PostgreSQL schema (server install).
- `schema.sqlite.ts` — SQLite schema (standalone binary mode).
- `sqlite-init.ts` — SQLite table creation DDL and indexes.

> **CRITICAL RULE**: Whenever adding or altering tables/columns in `schema.ts`, you **must** also update `schema.sqlite.ts` and `sqlite-init.ts` to keep SQLite and PostgreSQL in sync!

Key relationships:

- **`households` / `household_members`** — The tenant, and the logins in it. Each member is bound to one `owners` row (the person they are).
- **`owners`** — People who share finances (e.g., "Self", "Partner"). Transactions can be split between multiple owners via the `transaction_owners` junction table, which tracks each owner's `amount` and `percentage` share.
- **`categories`** — One set per household. `isSystem` marks a default; core ones (income, investments, transfers) cannot be deleted. Supports parent/child hierarchy via `parentId`.
- **`integrationCredentials`** — A household's stored credentials (API key, token) for a non-Gmail enrichment source, encrypted as one JSON blob per `(householdId, provider)`. `status` is `invalid` once the vendor refused them.
- **`transactionEnrichments`** — Order details (items, charges, details as JSONB) attached to a transaction. `sourceType` / `sourceRecordId` say which kind of source and which record it came from (replacing the old `gmailMessageId`, which older databases keep, unused).
- **`categorizationRules`** — One set per household. `source = 'system'` marks a default rule (priority 1100+), which is editable and runs after the household's own (`source = 'user'`, priority 1–999).
- **`invoices`** — A snapshot/report grouping statements and their transactions. Contains `invoiceStatements` (which statements are included) and `invoiceItems` (denormalized transaction snapshots with owner data stored as JSONB).
- **`dedupHash`** on `transactions` — unique constraint preventing duplicate imports.

### Adding a New Enricher (vendor or category)

Full guide, with a worked example and an AI-agent prompt: `docs/customization/enrichers.md`.

1. Create `packages/enrichers/src/providers/<vendor>.provider.ts` implementing `EmailEnrichmentProvider` (`source: { type: 'gmail', senders }`; copy `examples/fuel-station.provider.ts`) or `ApiEnrichmentProvider` (`source: { type: 'api', credentials, fetch }`; copy `examples/fuel-api.provider.ts`).
2. Register it in `packages/enrichers/src/registry.ts`.
3. New kind of vendor? Add an entry to `packages/enrichers/src/categories.ts`. The Connectors menu and switches follow on their own; add the icon name to `ICONS` in `apps/web/components/enrichment/connector-sections.tsx`.
4. Try it on saved emails (`.eml`) or API response bodies (`.json`): `pnpm --filter @wridhy/enrichers try <provider> <file> --lines`. Test with `pnpm --filter @wridhy/enrichers test`.

Sources are run by `apps/api/src/services/enrichment-sources/` (one runner per `source.type`); `enrichment.service.ts` only runs them, then matches and stores, and knows no source or vendor by name. API credentials a household types in live encrypted in `integration_credentials` (`integration-credentials.service.ts`) and are never sent to the browser; Gmail's OAuth grants stay in `gmail_connections`. A `browser` source has no server runner: the user's browser reads the vendor's site (a bookmark built by `apps/web/lib/bookmarklet.ts`, handing records to `apps/web/app/(app)/sync/[providerId]/`) and `POST /v1/enrichment/providers/:id/push` calls `pushBrowserRecords`. A new *kind* of source is a new `source.type`, a runner and a branch in `enrichment.service.ts`: see "Adding a new kind of source" in the guide.

Never commit real emails or invoices (keep them in `.for_agents/`).

### Adding a New Holdings Source

One file: `packages/holdings/src/providers/<name>.provider.ts` implementing `HoldingsProvider` (copy `examples/example-statement.provider.ts` for a PDF in the mailbox, `examples/example-broker.provider.ts` for a broker API, or `zerodha-stocks.provider.ts` for one with a daily sign-in), then list it in `registry.ts`. Declare the provider's own setup screens (`setup`: guide text and fields of any number and type) and screen text on the provider; the generic `SetupWizard` renders them, so do not edit the API or web app. Full guide, with a worked example and an AI-agent prompt: `docs/customization/holdings.md`. Never commit real statements or API responses (keep them in `.for_agents/`).

### Adding a New Bank Parser

1. Create `packages/parsers/src/banks/<bankid>.parser.ts` implementing the `BankParser` interface from `base.parser.ts`.
2. Register it in `packages/parsers/src/parser-registry.ts`.

A bank usually has several statement formats (PDF, CSV, XLS), each needing its own parser plus a composite. Full guide, with an AI-agent prompt: `docs/customization/parsers.md`.

### Adding a New API Route

1. Create `apps/api/src/routes/<name>.ts` exporting a `Hono` instance.
2. Apply `authMiddleware` via `.use('*', authMiddleware)`.
3. Mount it in `apps/api/src/index.ts` under `/v1/<name>`.

### Environment Variables

**`apps/api/.env`:**

```
DATABASE_URL=postgres://momoney:momoney_dev@localhost:5432/momoney_db
BETTER_AUTH_SECRET=your_super_secret_string
```

**`apps/web` (optional, defaults shown):**

```
NEXT_PUBLIC_API_URL=http://localhost:3001
```
