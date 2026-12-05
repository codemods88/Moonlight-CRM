# Moonlight CRM — Feature Gap Analysis

**Date:** 5 December 2026  
**Basis:** direct inspection of routes, Prisma models and frontend pages. “Documented” is not treated as “working”.

Legend: **Working** = server route + persistence + UI; **Partial** = some of the capability exists; **Missing** = no implementation found.

## 1. Sales management

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| Lead capture | Working | Contacts, imports, inbound email creates contacts/conversations |
| Lead qualification | Partial | Lead score, tags, status fields; no qualification framework |
| Lead assignment | Partial | Mailbox round-robin/team routing and deal-assignment notifications; no general lead assignment rules |
| Custom sales pipelines | Working | `Pipeline`/`PipelineStage`, settings UI |
| Sales forecasting | Partial | Weighted pipeline and close-date reporting; no forecast snapshots or quotas |
| Sales targets | Missing | No target model or UI |
| Commission tracking | Missing | No commission model |
| Lost-deal analysis | Partial | `lostReason` is stored; no dedicated analysis view |
| Customer acquisition tracking | Partial | Contact/deal timestamps and reports; no campaign/source attribution model |
| Automatic assignment rules | Missing | Only mailbox routing exists |

## 2. Quotes and commercial management

| Capability | Status |
| --- | --- |
| Product/service catalogue | **Missing** |
| Customer quotations | **Partial** | Workspace-scoped API; no customer approval or UI |
| Custom quotation numbers | **Working** | Unique per workspace, chosen by the caller |
| Line items | **Working** | Integer quantities and minor-unit prices, with stored snapshots |
| Discounts | **Working** | Basis-point discounts per line |
| Tax calculations | **Working** | Basis-point tax on discounted line totals |
| Expiry dates | **Working** | Quote valid-until date |
| PDF generation | **Missing** |
| Customer approval | **Missing** |
| Revision history | **Missing** |
| Credit notes | **Partial** | Negative-line ledger and invoice reconciliation; no UI or PDF |
| Quote → sales order | **Missing** |

Important design constraint: `Deal.amount` is an integer in major currency units. New quote/invoice models must store integer **minor units** and an explicit currency, otherwise GBP pence cannot be represented accurately.

## 3. Invoicing and payments

All missing: invoice creation, numbering, due dates, payment status, partial payments, outstanding balance, PDF invoices, credit notes, recurring invoices, payment history. No claim of accounting compliance can be made.

## 4. Workflow automation

| Capability | Status |
| --- | --- |
| Visual builder | Missing |
| Trigger conditions | Missing (sequences have fixed triggers only) |
| If/else logic | Missing |
| Automated tasks | Partial (sequence steps can create activity/email behaviour, not general tasks) |
| Email notifications | Partial (mailbox/SLA notifications exist) |
| Follow-up reminders | Partial (task due notifications) |
| Lead assignment | Partial (mailbox routing only) |
| Scheduled actions | Partial (in-process sequence scheduler) |
| Execution history | Partial (`SequenceRun`) |
| Retry/error handling | Partial (outbox retries; no workflow run retries) |
| Duplicate execution protection | Partial (outbox idempotency; no workflow-level key) |

## 5. Customer portal

Missing entirely: no customer identity, portal login, quote approval, invoice view, payment history, document upload, portal tickets or customer messaging.

## 6. Reporting

| Report | Status |
| --- | --- |
| Revenue / closed won | Working |
| Sales performance | Partial (by owner and pipeline) |
| Lead conversion | Partial (win rate, not stage conversion cohorts) |
| Customer acquisition | Partial |
| Outstanding invoices | Missing (no invoices) |
| Employee performance | Partial (owner grouping) |
| Pipeline performance | Working |
| Customer retention / churn | Missing |
| Activity tracking | Working |
| Forecasting | Partial (weighted pipeline) |
| Date filters and export | Working (CSV) |

## 7. Communications

| Channel | Status |
| --- | --- |
| Email (shared mailbox) | Working, advanced |
| Email deliverability checks | Partial (SPF/DMARC lookup; DKIM selector cannot be verified) |
| Calendar sync | Missing |
| Meeting scheduling | Missing |
| SMS | Missing |
| WhatsApp Business | Missing |
| Telephony | Missing |

No provider adapter should report success without real credentials; the current outbox already represents undelivered mail honestly.

## 8. AI

Missing. The safe architecture is a provider-agnostic interface with workspace configuration, encrypted keys, permission-scoped retrieval, confirmation before writes/sends, and a non-AI fallback.

## 9. UK localisation

| Capability | Status |
| --- | --- |
| GBP | Selectable; **now the default for new workspaces** |
| Europe/London | Selectable; **now the default for new workspaces** |
| Two decimal places | Configurable; **now the default for new workspaces** |
| UK address formatting | Missing (free-form address fields) |
| UK postcode validation | Missing |
| Country selection | Partial (free-text country) |
| International phone numbers | Missing (free-text phone) |
| Configurable date formats | Working |
| Configurable currency | Working |
| Multiple currencies | Missing (one workspace currency; no per-document currency/FX) |
| Business tax settings | Missing (no tax rate/label/inclusive settings) |

Existing workspaces keep their original settings. The new defaults are applied only when a workspace is created.

## 10. Recommended build order

1. Commercial core: products → quotes → invoices/payments → PDFs.
2. Customer portal on a separate identity.
3. Durable workflow engine and builder.
4. Reporting completion (conversion, retention, AR ageing, commissions).
5. AI assistant and calendar sync.
6. SMS/WhatsApp/telephony adapters only when provider credentials exist.
7. Localisation completion: address/postcode/phone/tax/multi-currency.
