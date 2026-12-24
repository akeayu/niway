# NIWAY Modular Financial Workspace — Product and Engineering Specification

Status: implementation baseline for the NIWAY device UI branch. This document does not authorize production deployment, schema execution against production, or release.

## Product principles

- Product identity: **NIWAY / ንዋይ**. No legacy MYFIN branding in user-facing content.
- Amharic-first, Ethiopian Calendar (E.C.) and Gregorian (G.C.) support; persist canonical dates and explicitly record the calendar used for user input/display.
- Offline-first and local-first. Core planning, calendar, KPI calculations, reporting, invoices, and profile/business workspace operations must remain usable offline where local data is sufficient.
- Every module is a focused route/view with a summary landing page, contextual actions, drill-down details, and no single unbounded scroll page.
- Reuse design tokens, typography, icon registry, form controls, modals, confirmation dialogs, preview surfaces, empty/error/loading states, and permission-aware navigation.
- Do not fabricate KPI actuals. Derive actuals from posted ledger entries or clearly label manually-entered observations.

## Navigation and modular page map

1. Home / Overview: workspace selector, period summary, alerts, upcoming calendar items, KPI snapshots, quick actions.
2. Planning:
   - Strategic plan (multi-year horizon, objectives, outcomes, initiatives, owners, assumptions, risk register).
   - Annual plan.
   - Half-year plan (H1/H2).
   - Quarterly plan (Q1–Q4).
   - Monthly plan.
   - Weekly and custom-period plans.
   - Plan hierarchy and alignment: strategic objective → annual outcome → half-year milestone → quarterly initiative → monthly/weekly action.
   - Plan versions, approval state, review cadence, and audit history.
3. Calendar:
   - Month/week/day/agenda views; E.C./G.C. display and date picker.
   - Events linked to plan objectives, milestones, tasks, budgets, invoices, and review meetings.
   - Recurrence, reminders, completion state, owner/assignee, and event audit.
   - Calendar is a shared service used by Planning, Budget, KPI reviews, and Reports.
4. Budget:
   - Overview; envelopes/categories; create/edit; allocations; actual-vs-budget; forecast; variance; savings goals; scenario comparison.
   - Budgets are scoped to workspace, currency, calendar convention, and period.
   - Period plans inherit allocations only through explicit user action; no silent overwrites.
5. KPI & Performance:
   - KPI catalog with definition, formula, unit, owner, target, baseline, cadence, source, and guardrails.
   - Actuals from ledger/calendars/tasks where possible; manual actuals require provenance.
   - Target-vs-actual, trend, variance, confidence/data-quality state, and drill-down.
6. Plan Performance Monitor:
   - Strategy map, milestone status, progress, overdue actions, budget burn, KPI attainment, risks, blockers, review history.
   - Filters by period, workspace, objective, owner, and status.
7. Reports:
   - Modular report library, not one long page.
   - Financial statements, cash flow, budget variance, plan progress, KPI scorecards, invoice/tax summaries, business reports, custom report builder.
   - Date range and E.C./G.C. selector; saved report definitions; CSV/XLSX/PDF/print previews; export audit.
8. Profile:
   - Personal identity, contact details, locale, calendar, avatar, security, sessions, data export and recovery.
9. Business & Workspace:
   - Business registration, encrypted local business workspace, business switcher, business profile, membership and role invitations, linking/connection requests, access review.
   - Explicit distinction between locally registered business workspaces and remotely verified organizations.
10. Settings:
    - Account, language, fonts, calendar, currency/number formats, appearance, notifications, privacy/security, backup, accessibility, connected apps.
11. User dropdown:
    - Avatar/name, active workspace switcher, profile, business/workspace, settings, help, lock, sign out; keyboard/touch accessible and permission-aware.
12. Invoices:
    - Invoice list, draft/create, customer details, line items, taxes/discounts, payment terms, numbering, status, preview, PDF/share/print, payment recording.
    - Invoice posting/ledger integration must be explicit and idempotent; drafts do not affect ledger balances.

## Accounting, ERP, and financial-close capability benchmark

NIWAY must benchmark the capabilities of the following products and implement the relevant strengths as native NIWAY capabilities. This is capability research and product design, not a claim of partnership, certification, feature parity, or permission to copy proprietary code, branding, or interface assets.

### Platform-by-platform capability map

- **QuickBooks Online** — benchmark approachable small-business bookkeeping, chart-of-accounts workflows, bank-feed matching, receipt capture, recurring invoices/bills, estimates-to-invoices, cash-flow visibility, project/job costing, accountant collaboration, and customizable management reports. NIWAY target: fast guided bookkeeping, transaction categorization rules, receipt-to-transaction workflow, recurring schedules, and accessible SME dashboards.
- **Zoho Books** — benchmark configurable workflow automation, approval rules, customer/vendor portals, inventory and reorder points, sales/purchase orders, project budgets, timesheets, retainer billing, document attachments, scheduled reports, and broad Zoho ecosystem connectivity. NIWAY target: visual no-code/low-code workflow rules, approval queues, customer/vendor self-service, project accounting, and extensible business app connectors.
- **Xero** — benchmark bank reconciliation and suggested matching, multi-user/accountant collaboration, multi-currency accounting, cash visibility, connected app ecosystem, and reconciliation workflows. NIWAY target: explainable matching suggestions, reconciliation workbench, controlled multi-currency ledger, accountant role, and integration framework.
- **FreshBooks** — benchmark service-business invoicing, estimates, time tracking, project/client profitability, expense capture, recurring/retainer billing, and client collaboration. NIWAY target: service-business workspace, timer/timesheets, billable expense capture, project profitability, retainers, and polished client-facing invoice/estimate flows.
- **Sage Intacct** — benchmark mid-market financial management: multi-entity accounting, dimensions, consolidation, intercompany accounting, advanced financial reporting, budgeting, AP automation, purchasing, project/revenue management, and financial assurance/close assistance. NIWAY target: dimension-aware ledger, entity consolidation, intercompany eliminations, multi-dimensional reports, controlled AP automation, and configurable finance controls.
- **Oracle NetSuite** — benchmark unified ERP breadth: subsidiaries and global consolidation, multiple accounting books/standards, intercompany transactions, order-to-cash, procure-to-pay, inventory, revenue recognition, role-based controls, auditability, and operational-finance integration. NIWAY target: staged ERP domain model with subsidiaries, branches, intercompany journals, inventory and order lifecycle, configurable accounting books, and consolidated group reporting.
- **Wave** — benchmark low-friction small-business bookkeeping, invoicing, receipt scanning, expense tracking, bank transaction imports, and simple cash-flow/reporting experiences. NIWAY target: a deliberately simple starter mode with guided setup, low cognitive load, receipt inbox, and clear upgrade path to advanced accounting. Do not promise payment rails or bank connections that are unavailable in the user's country.
- **Microsoft Dynamics 365 Business Central** — benchmark integrated finance and operations: general ledger, receivables/payables, purchasing, sales orders, inventory, projects/jobs, fixed assets, approvals, dimensions, reporting, Microsoft 365/Excel/Power BI collaboration, and assisted workflows. NIWAY target: finance-to-operations workflows, dimension tagging, fixed-asset lifecycle, purchase/sales order flow, and export/connector architecture for office and BI tools.
- **Sage 50 Accounts** — benchmark robust desktop/local accounting, cash-flow manager, bank reconciliation, recurring invoicing, inventory costing and serial tracking, purchase orders, job costing, multicompany accounting, audit trails, and extensive industry reports. NIWAY target: resilient local-first accounting, import/export and backup/restore, inventory valuation, cost codes, offline transaction capture, and controlled synchronization.
- **FloQast** — benchmark the financial-close layer rather than treating it as a general ledger: close calendar, close task ownership, account reconciliation certification, variance explanations, supporting-document requests, evidence collection, audit trail, and ERP-connected close status. NIWAY target: close-management workspace with close checklist templates, task dependencies, reconciliations, reviewer sign-off, evidence links, exception tracking, and close dashboards.

### Native NIWAY capability domains to converge these strengths

1. **Core accounting engine:** double-entry general ledger; configurable chart of accounts; journals; AR/AP; customer/vendor subledgers; accruals/deferrals; recurring transactions; period locks; reversals; audit trail; immutable posting history; reconciliation.
2. **Cash and banking:** cash position; account register; statement import (CSV/OFX where supported); matching rules; duplicate detection; suggested matches with explainable confidence; reconciliation sessions; cash-flow forecast. Live bank feeds and payment initiation are connector- and country-dependent.
3. **Sales and receivables:** estimates/quotes, sales orders, invoices, credit notes, recurring/retainer billing, customer statements, collections reminders, customer portal, receipts, and invoice-to-ledger posting.
4. **Purchasing and payables:** vendor onboarding, purchase requests/orders, goods receipt, bills, approvals, payment scheduling/recording, vendor credits, duplicate-bill detection, and three-way matching where purchasing/inventory data exists.
5. **Inventory and operations:** item/service catalog, warehouses/locations, stock movements, reorder points, purchase/sales fulfillment, serialized/batch items, units of measure, landed cost, costing methods, and stock-to-ledger reconciliation.
6. **Projects and job costing:** project/task hierarchy, budgets, time and expense capture, billable/non-billable costs, labor/material/overhead cost codes, milestone billing, profitability, and budget-versus-actual reporting.
7. **Strategic planning and FP&A:** multi-horizon plans, annual/quarterly operating plans, driver-based budgets, scenarios, forecasts, cash runway, rolling forecasts, sensitivity analysis, targets, and actual-versus-plan.
8. **Multi-entity and consolidation:** legal entities, branches, departments, dimensions, intercompany accounts and eliminations, consolidation calendars, currency translation, group reporting, and entity-level permissions.
9. **Fixed assets and revenue controls:** asset register, capitalization, depreciation schedules, disposals, approval controls, contract/project revenue schedules, deferred revenue, and recognition policies. Each policy must be configurable and reviewed for applicable accounting standards.
10. **Financial close and assurance:** close calendar, recurring close templates, task dependencies, reconciliations, preparer/reviewer sign-off, evidence attachments, journal anomaly/duplicate checks, variance commentary, period lock, and audit-ready close pack.
11. **Reporting and analytics:** drill-through financial statements, custom dimensions, management packs, saved report definitions, scheduled exports, dashboards, KPI scorecards, and governed data definitions.
12. **Workflow and controls:** visual rule builder, maker-checker approvals, role/attribute-based permissions, segregation-of-duties checks, exception queues, notifications, and complete audit events.
13. **Integration and migration hub:** CSV/XLSX import/export, mapping templates, opening-balance migration, duplicate detection, reconciliation-before-cutover, connector APIs/webhooks, import logs, retry/idempotency, and explicit sync conflict resolution.
14. **Document intelligence:** receipt/bill/invoice capture, OCR-assisted field extraction, attachment linking, confidence scores, human verification, and source-document retention.
15. **User experience modes:** simple sole-proprietor mode, growing-business mode, accountant/finance-team mode, and multi-entity enterprise mode. Modes change navigation density and workflows, not accounting correctness or access controls.

### Cross-cutting accounting and data integrity rules

- All financial transactions use integer minor units or a rigorously defined decimal representation; never binary floating-point for posted money.
- Every posted journal balances by currency and accounting book. Posting is atomic, idempotent, traceable, and reversible only through an auditable reversal/correction workflow.
- Separate transaction currency, functional currency, and reporting currency; preserve exchange-rate source, timestamp, and rate used.
- Store canonical dates and time-zone-aware timestamps; support E.C. and G.C. as explicit input/display calendars without changing the underlying accounting date.
- Support configurable fiscal years, accounting periods, dimensions, cost centers, projects, departments, branches, and legal entities.
- Draft, pending, approved, posted, voided, and reversed states have distinct semantics. Draft or void documents never affect posted ledger actuals.
- Enforce maker-checker approval and segregation of duties for sensitive posting, payment, period-close, and master-data operations.
- Preserve source documents, import provenance, external IDs, and audit events. Every connector sync must be retry-safe and idempotent.
- Accounting standards, tax rules, invoice requirements, payroll, payment rails, and bank feeds are jurisdiction-specific. Ethiopia localization must be validated against current Ethiopian law, tax authority requirements, banking access, and professional accounting review before being marked production-ready.
- AI may extract, classify, suggest matches, explain variances, and flag anomalies; it must not silently post journals, approve payments, alter locked periods, or fabricate evidence. Human authorization and audit records are mandatory.

### Integration strategy

- NIWAY's ledger and domain services remain the authoritative source for native NIWAY transactions. External accounting systems connect through isolated adapters and explicit import/export/sync policies.
- Build a connector contract with capability discovery: supported, partial, unavailable, or unverified for each provider, country, account type, and operation.
- Never imply that a named provider integration exists until authenticated, tested, and documented. Never scrape private accounts or store provider credentials in plaintext.
- Support controlled migration from QuickBooks, Zoho Books, Xero, FreshBooks, Sage 50, Sage Intacct, NetSuite, Business Central, and other systems using validated export formats and mapping previews.
- External system records must retain provider name, external object ID, source timestamp, sync status, and conflict resolution history.
- No external provider is a required dependency for NIWAY's core offline accounting, planning, or reporting functions.

## Shared UI platform

- Reusable responsive page shell, breadcrumbs, tab bars, section cards, data tables, filters, date/period pickers, charts, KPI tiles, progress/variance indicators, empty states, skeletons, toasts, and accessible command/dropdown menus.
- Dialog primitives: create/edit modal, destructive confirmation, unsaved-changes confirmation, approval dialog, preview modal/drawer, invoice preview, export preview.
- Icon registry with at least 100 verified, named icons grouped by navigation, finance, planning, calendar, reporting, security, business, and actions. No arbitrary emoji substitutions; every icon has accessible text/label.
- Amharic font pack: bundle and register suitable Ethiopic fonts with deterministic fallbacks; test glyph coverage, line-height, weight, numbers, and mixed Amharic/Latin layout on Android and web.
- Shared localization dictionary and number/date/currency formatters; avoid hard-coded labels in event handlers.

## Domain model and integration requirements

- Plan, PlanPeriod, Objective, Initiative, Milestone, ActionItem, CalendarEvent, KPI, KPIObservation, Budget, BudgetAllocation, BudgetActual, Scenario, Risk, ReportDefinition, Invoice, InvoiceLine, Customer, Workspace, WorkspaceMembership, and AuditEvent.
- Every tenant/workspace-owned record carries workspace identity, ownership/permission checks, created/updated timestamps, and audit semantics.
- Plan periods have explicit type (strategic, annual, half-year, quarter, month, week, custom), start/end canonical dates, display calendar, parent plan, status, and version.
- Calendar events reference source entity type/id and retain their own lifecycle; deleting a source must not silently erase event history.
- KPI formulas are versioned and deterministic. Store observed value, source, observation time, period, and quality state.
- Budget actuals reconcile to posted ledger entries only; pending/draft/void entries are excluded.
- Invoice posting must create balanced ledger entries exactly once; idempotency key and reversal workflow required.
- Local-first repositories and migrations must be tested with upgrade fixtures and SQLCipher; no destructive migration or data reset.

## Delivery sequence and acceptance gates

### M0 — Architecture and data contract
- Inventory existing routes, forms, repositories, migrations, and tests.
- Map existing strategy plan, budgets, profile, business registration, reports, and calendar support to the domain model.
- Publish migration plan and compatibility risks before schema edits.

### M1 — Shared UI foundation and navigation
- Modular page shell, dropdown/workspace switcher, icon registry, Amharic font loading, reusable modal/confirmation/preview components.
- Acceptance: responsive web + Android, keyboard and screen-reader labels, route restoration, no broken existing controls.

### M2 — Planning hierarchy and calendar
- Period plans, objectives/milestones/actions, E.C./G.C. calendar, recurring events, reminders, cross-links.
- Acceptance: period hierarchy and calendar links persist offline and survive restart; date conversion tests cover leap-year and boundary dates.

### M3 — Budget and KPI integration
- Budget allocations and ledger-derived actuals, KPI definitions/observations, forecast and variance, performance monitor.
- Acceptance: reconciled totals match posted ledger queries; no draft/void transactions counted; deterministic KPI tests.

### M4 — Modular reporting and invoice lifecycle
- Report library and report builder, previews/exports, invoice draft/preview/post/payment/reversal.
- Acceptance: report totals reconcile; invoice posting balanced and idempotent; PDF preview and export tests.

### M5 — Profile, business linking, settings hardening
- Separate profile/business/settings modules, role-aware business switcher, connection request and invitation workflows.
- Acceptance: authorization matrix, offline states, encryption, audit and recovery tests.

### M6 — Accounting and operations depth
- Core GL/AP/AR, banking reconciliation, inventory, purchasing, sales, projects/job costing, fixed assets, and document capture.
- Acceptance: double-entry invariants, subledger-to-GL reconciliation, stock valuation, import idempotency, and offline recovery tests.

### M7 — Multi-entity ERP and financial close
- Dimensions, intercompany, consolidation, configurable books, close calendar, reconciliation certification, evidence packs, and finance assurance.
- Acceptance: consolidated statements reconcile to entity books; intercompany eliminations balance; close evidence and approvals are auditable.

### M8 — Connectors, migration, and localization
- Provider adapters, migration tooling, integration marketplace, country-specific configuration, Ethiopian accounting/tax validation.
- Acceptance: provider capability matrix, repeatable import tests, conflict handling, jurisdiction sign-off, and explicit supported/partial/unavailable status.

## Non-goals and safety boundaries

- Do not invent remote integration or claim a business is externally verified when only a local workspace exists.
- Do not run production migrations, deploy, merge, or publish a release as part of this implementation.
- Do not clear app data or change SQLCipher key material to test the new features.
- CI uses synthetic fixtures only; no real personal or financial records.
