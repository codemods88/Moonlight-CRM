import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { SprocketLogo } from "../components/Logo";
import { useTitle } from "../lib/hooks";

type LegalDoc = "eula" | "dpa" | "privacy";

const TITLES: Record<LegalDoc, string> = {
  eula: "End User Licence Agreement",
  dpa: "Data Processing Addendum",
  privacy: "Privacy Notice",
};

const UPDATED = "6 December 2026";

export default function LegalPage() {
  const { doc: requested } = useParams<{ doc: string }>();
  const doc: LegalDoc = requested === "dpa" || requested === "privacy" ? requested : "eula";
  useTitle(TITLES[doc]);
  return (
    <div className="pricing-shell">
      <nav className="pricing-nav">
        <Link to="/pricing" className="pricing-brand">
          <SprocketLogo size={26} /> Moonlight CRM
        </Link>
        <div className="inline" style={{ gap: 16 }}>
          <Link to="/pricing">Pricing</Link>
          <Link to="/login">Log in</Link>
        </div>
      </nav>
      <main className="legal-content">
        <div className="legal-heading">
          <div className="pricing-kicker">Legal</div>
          <h1>{TITLES[doc]}</h1>
          <p>Last updated {UPDATED}</p>
        </div>
        {doc === "eula" ? <Eula /> : doc === "dpa" ? <Dpa /> : <Privacy />}
        <div className="legal-contact">
          Questions about this document? Contact <a href="mailto:legal@moonlightcrm.example">legal@moonlightcrm.example</a>.
        </div>
      </main>
      <footer className="pricing-footer">
        <span>Moonlight CRM</span>
        <div className="inline" style={{ gap: 16 }}>
          <Link to="/legal/eula">EULA</Link>
          <Link to="/legal/dpa">DPA</Link>
          <Link to="/legal/privacy">Privacy</Link>
          <Link to="/pricing">Pricing</Link>
        </div>
      </footer>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Eula() {
  return (
    <>
      <Section title="1. Agreement">
        <p>
          This End User Licence Agreement governs access to and use of the Moonlight CRM service. By creating an
          account, starting a trial or subscribing, you agree to this agreement on behalf of the organisation you
          represent. If you do not have authority to bind that organisation, do not use the service.
        </p>
      </Section>
      <Section title="2. Subscriptions and trials">
        <p>
          Paid plans renew automatically at the interval shown at checkout until cancelled. Card-paid subscriptions
          include the trial period displayed on the pricing page; invoice subscriptions are billed from their start
          date. At the end of a trial, the subscription begins billing unless cancelled before the trial ends. You
          can cancel from the billing portal or by contacting support.
        </p>
      </Section>
      <Section title="3. Fees and taxes">
        <p>
          Fees are stated exclusive of VAT, GST and other applicable taxes. Checkout calculates tax using the
          billing address and tax identifier you provide. You are responsible for keeping billing information
          accurate. Late or failed payments may result in suspension of paid features after notice.
        </p>
      </Section>
      <Section title="4. Acceptable use">
        <p>
          You may use the service only for lawful business purposes and in accordance with your agreements with
          your own customers. You must not attempt to access another workspace, interfere with the service,
          reverse engineer protected components, send unlawful or unsolicited communications, or use the service
          to infringe intellectual property or privacy rights.
        </p>
      </Section>
      <Section title="5. Customer data">
        <p>
          You retain ownership of the data you submit. You grant us the rights needed to host, process, back up and
          support that data. Our handling of personal data is described in the Data Processing Addendum and the
          Privacy Notice. You are responsible for having a lawful basis to process data you upload.
        </p>
      </Section>
      <Section title="6. Availability and support">
        <p>
          We work to keep the service available and secure, but the service is provided without a guarantee of
          uninterrupted availability. Scheduled maintenance, third-party outages and events outside our reasonable
          control may affect access. Support is available through the channels published for your plan.
        </p>
      </Section>
      <Section title="7. Termination">
        <p>
          You may stop using the service at any time. We may suspend or terminate access for material breach,
          non-payment, unlawful use or a security risk. On termination, you may export your data during the period
          described in the Privacy Notice, after which it may be deleted in accordance with our retention policy.
        </p>
      </Section>
      <Section title="8. Liability">
        <p>
          To the maximum extent permitted by law, neither party is liable for indirect, incidental or consequential
          loss, loss of profits or loss of data. Our aggregate liability arising from the service is limited to the
          fees paid for the twelve months before the event giving rise to the claim.
        </p>
      </Section>
      <Section title="9. Governing law">
        <p>
          This agreement is governed by the laws of England and Wales, and the courts of England and Wales have
          exclusive jurisdiction, unless mandatory local law requires otherwise.
        </p>
      </Section>
    </>
  );
}

function Dpa() {
  return (
    <>
      <Section title="1. Roles">
        <p>
          For personal data processed through the service, the customer is the controller and Moonlight CRM is the
          processor, except where we act as an independent controller for account, billing and security records.
          This addendum applies where the customer is subject to data protection laws that require a processing
          agreement.
        </p>
      </Section>
      <Section title="2. Processing instructions">
        <p>
          We process personal data only to provide, secure, support and improve the service, to comply with law,
          and on the customer&apos;s documented instructions. The subject matter, duration, nature and purpose of
          processing, and the categories of data and data subjects, are described by the customer&apos;s
          configuration and use of the service.
        </p>
      </Section>
      <Section title="3. Confidentiality and security">
        <p>
          Personnel with access to personal data are bound by confidentiality obligations. We maintain appropriate
          technical and organisational measures, including access controls, encryption in transit, tenant
          isolation, audit logging, backups and incident response procedures.
        </p>
      </Section>
      <Section title="4. Subprocessors">
        <p>
          The customer authorises use of the subprocessors needed to operate the service, including hosting,
          email delivery and payment processing providers. We impose data protection obligations on subprocessors
          and remain responsible for their performance. A current subprocessor list is available from
          legal@moonlightcrm.example.
        </p>
      </Section>
      <Section title="5. International transfers">
        <p>
          Where personal data is transferred outside the UK or European Economic Area, we use an appropriate
          transfer mechanism, such as the UK International Data Transfer Addendum or the European Commission&apos;s
          Standard Contractual Clauses, together with supplementary safeguards where required.
        </p>
      </Section>
      <Section title="6. Assistance and requests">
        <p>
          Taking into account the nature of processing, we assist the customer with data subject requests,
          security assessments, breach notifications and consultations with supervisory authorities. The customer
          is responsible for responding to data subject requests unless it asks us to assist.
        </p>
      </Section>
      <Section title="7. Incidents">
        <p>
          We notify the customer without undue delay after becoming aware of a personal data breach affecting
          customer data. The notice includes the information reasonably available to help the customer meet its
          own notification obligations.
        </p>
      </Section>
      <Section title="8. Return and deletion">
        <p>
          On termination, the customer may export its data using the service&apos;s export tools during the
          applicable retention window. After that window, we delete or anonymise personal data unless law requires
          retention, and certify deletion on written request where required.
        </p>
      </Section>
      <Section title="9. Audits">
        <p>
          We make information about our security controls available to support customer diligence. Where an audit
          is required by law, we cooperate on reasonable notice, subject to confidentiality and without requiring
          access to other customers&apos; data or systems.
        </p>
      </Section>
    </>
  );
}

function Privacy() {
  return (
    <>
      <Section title="What we collect">
        <p>
          We collect account details, workspace content, billing information and technical logs needed to operate
          and secure the service. Payment card details are handled by our payment provider and are not stored by
          Moonlight CRM.
        </p>
      </Section>
      <Section title="How we use it">
        <p>
          We use information to provide the service, process subscriptions and invoices, prevent abuse, support
          customers and meet legal obligations. We do not sell personal data. We use service providers for hosting,
          email and payments under appropriate contracts.
        </p>
      </Section>
      <Section title="Retention and rights">
        <p>
          We retain data for the life of the workspace and for the period needed to meet legal, tax and security
          obligations. Depending on your location, you may have rights to access, correct, export or delete personal
          data. Workspace administrators can export or delete much of their data directly; other requests can be sent
          to privacy@moonlightcrm.example.
        </p>
      </Section>
    </>
  );
}
