# Moonlight CRM — Remaining Work

**Date:** 5 December 2026  
Ordered by value: security and data integrity first, then commercial capability, then polish. Issue IDs refer to `MOONLIGHT_FULL_TECHNICAL_AUDIT.md`.

## P0 — none confirmed

No confirmed P0 (authentication bypass, cross-tenant read, data-loss bug) was found. This is not a guarantee; the items below remain serious.

## P1 — before selling as a SaaS

| Order | Item | ID | Acceptance criteria |
| --- | --- | --- | --- |
| 1 | External audit anchoring | SEC-05b | Daily signed digest in retention-locked storage, SIEM export and an independent verification command; the in-database chain and `GET /settings/audit/verify` are already implemented |
| 2 | Email verification | SEC-01 | Token flow, resend, expiry, verified gate for workspace creation/invite acceptance, existing-account grace path |
| 3 | Session hardening | SEC-02, SEC-03 | Idle timeout with warning, concurrent-session cap, CSRF token on cookie mutations, tests for expiry and token rejection |
| 4 | Shared rate limiting | SEC-04 | Auth/sensitive limits enforced across replicas; documented proxy limits |
| 5 | API-key network and rotation controls | SEC-06 | CIDR allowlist, per-key quota, last-used IP, expiry warning, dual-key rotation window |
| 6 | Money model for commercial documents | DATA-01 | Quote/invoice line totals stored in integer minor units; property-based tests for tax/discount rounding |
| 7 | Quotes and invoices | FEAT-01 | Products, quotes, revisions, approvals, invoices, partial payments, credit notes, PDFs, numbering, tests |
| 8 | Customer portal | FEAT-02 | Separate identity, invite/accept, scoped reads, quote approval, invoice/payment view, uploads, tickets |
| 9 | Workflow automation | FEAT-03 | Durable leased worker, triggers/conditions/delays, retries, idempotency, execution history, builder UI |
| 10 | Independent penetration test | — | External test, remediation of P1 findings, summary published |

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
