# Moonlight CRM — Remaining Work

**Date:** 5 December 2026  
Ordered by value: security and data integrity first, then commercial capability, then polish. Issue IDs refer to `MOONLIGHT_FULL_TECHNICAL_AUDIT.md`.

## P0 — none confirmed

No confirmed P0 (authentication bypass, cross-tenant read, data-loss bug) was found. This is not a guarantee; the items below remain serious.

## Completed in the current security tranche

- **SEC-01:** email verification with one-hour links, resend, workspace/invite gate and a migration grace path for existing accounts.
- **SEC-02b:** concurrent-session cap and `lastActiveAt` on the session list.
- **SEC-03:** strict `X-Moonlight-CSRF` header for cookie-authenticated mutations.
- **SEC-04:** database-backed rate-limit buckets shared across replicas.
- **TEST-03:** expanded cross-workspace adversarial tests for records, settings and search.
- **DATA-01:** quote and invoice tables store amounts in integer minor units with explicit currency and per-line tax/discount snapshots; rounding is integer-only and property-tested.

## P1 — before selling as a SaaS

| Order | Item | ID | Acceptance criteria |
| --- | --- | --- | --- |
| 1 | API-key network and rotation controls | SEC-06 | CIDR allowlist, per-key quota, last-used IP, expiry warning, dual-key rotation window |
| 2 | Quotes and invoices | FEAT-01 | **Partial:** integer minor-unit quote/invoice models, workspace CRUD routes, negative credit lines and credit-note reconciliation; still missing products, revisions, approvals, partial-payment workflows, PDFs, sales orders, UI and browser tests |
| 3 | Customer portal | FEAT-02 | Separate identity, invite/accept, scoped reads, quote approval, invoice/payment view, uploads, tickets |
| 4 | Workflow automation | FEAT-03 | Durable leased worker, triggers/conditions/delays, retries, idempotency, execution history, builder UI |
| 5 | Independent penetration test | — | External test, remediation of P1 findings, summary published |

## P2 — commercial depth and assurance

| Item | ID | Notes |
| --- | --- | --- |
| Distributed sequence scheduling | SEC-07 | Reuse the workflow job runner |
| Field-level permissions | SEC-08 | Sensitive fields redacted at serialization |
| Bundled antivirus | SEC-09 | ClamAV sidecar or mandatory scanner in production |
| SSO/SCIM | SEC-10 | OIDC/SAML and central deprovisioning |
| AI assistant | FEAT-04 | Provider interface, encrypted config, scoped retrieval, confirmation gates, no-AI fallback |
| Calendar sync and scheduling | FEAT-05 | ICS plus Google/Microsoft OAuth |
| Reporting completion | — | Conversion cohorts, retention/churn, AR ageing, commission, rep performance |
| UK localisation completion | — | Postcode/address validation, E.164 phone, country list, tax settings, per-document currency |
| Data subject requests | — | Per-contact export/erasure, workspace export, legal hold, retention schedule |
| Backup immutability and drills | — | Object-lock/offsite copies, scheduled restore verification |
| Access reviews | — | Share expiry, quarterly recertification, “explain access” endpoint |
| Supply-chain hardening | — | Secret scanning, SAST, SBOM, container scan, frozen lockfile already in CI |
| Threat model and IR runbook | — | STRIDE/data-flow, breach templates, tabletop |
| UI verification | UI-01 | Playwright suite plus manual critical-path review |

## P3 — polish and optional channels

- SMS, WhatsApp Business and telephony adapters (credentials required; never simulate delivery).
- Trust page, status page, security whitepaper, DPA and subprocessor list.
- SOC 2 readiness and control-evidence collection.
- Admin impersonation with consent, expiry and audit (only if customers require it).
- WebAuthn/passkeys and breached-password checks.
- Per-workspace encryption keys (BYOK).

## Suggested increments

1. **Assurance:** audit chain, email verification, session/CSRF, shared limits, key controls.
2. **Commercial core:** products, quotes, invoices, payments, PDFs.
3. **Portal:** separate identity and customer workflows.
4. **Automation:** durable job runner and workflow builder.
5. **Reporting and localisation:** forecasting, retention, AR, tax, addresses, multi-currency.
6. **AI and channels:** optional, credential-gated.
7. **Assurance evidence:** pen test, trust artifacts, restore drill.
