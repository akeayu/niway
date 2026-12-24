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

## Non-goals and safety boundaries

- Do not invent remote integration or claim a business is externally verified when only a local workspace exists.
- Do not run production migrations, deploy, merge, or publish a release as part of this implementation.
- Do not clear app data or change SQLCipher key material to test the new features.
- CI uses synthetic fixtures only; no real personal or financial records.
