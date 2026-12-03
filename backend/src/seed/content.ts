import { pick, type Rng } from "./random";

export type ContentContext = {
  firstName: string;
  lastName: string;
  company?: string;
  city: string;
  address?: string;
  product: string;
  amount?: number;
  rep: string;
};

export function reference(seq: number): string {
  return `BW-${new Date().getUTCFullYear()}-${String(seq).padStart(4, "0")}`;
}

const SUBJECTS = [
  (c: ContentContext) => `Your solar estimate for ${c.city}`,
  (c: ContentContext) => `Quick question about ${c.company ?? c.lastName} energy costs`,
  (c: ContentContext) => `Confirming your site survey`,
  (c: ContentContext) => `How is your system performing?`,
  (c: ContentContext) => `Add a home battery to your ${c.product}`,
  (c: ContentContext) => `Proposal sent: next steps for ${c.company ?? c.lastName}`,
  (c: ContentContext) => `Checking back in on your ${c.product} project`,
  (c: ContentContext) => `Roof measurements and shade report`,
  (c: ContentContext) => `Financing options for ${c.product}`,
  (c: ContentContext) => `Your interconnection paperwork`,
  (c: ContentContext) => `Maintenance visit scheduled`,
  (c: ContentContext) => `Referral thank-you and next steps`,
  (c: ContentContext) => `Battery sizing review for ${c.city}`,
  (c: ContentContext) => `Follow-up from the home show`,
];

const BODIES = [
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nAttached is the estimate we discussed for a ${c.product} at your property in ${c.city}. The proposal covers equipment, permits, and installation, and assumes the panel layout from our roof measurement.\n\nIf the numbers look right, reply with a good time this week and I will walk you through the incentive paperwork. Reference ${ref} on any questions.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nI pulled the last twelve months of usage for ${c.company ?? "your home"} and compared it against the production model for a ${c.product}. The estimate below reflects the current rate schedule and a conservative degradation curve.\n\nHappy to adjust the system size if your plans change. Reference ${ref}.\n\nThanks,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nYour site survey is confirmed. Our technician will arrive between 9:00 and 11:00 AM, walk the roof and main panel, and take shade readings. Please leave access to the garage and the electrical panel if you can.\n\nIf anything changes, call the office and reference ${ref}.\n\nSee you soon,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nChecking in now that your ${c.product} has been running for a few months. The monitoring portal shows steady production, and we would like to confirm that your first true-up statement matched expectations.\n\nReply with any questions about the app or the inverter alerts. Reference ${ref}.\n\nWarmly,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nWith the current evening rates, a home battery paired with your ${c.product} would cover most of your 5–9 PM usage. I put together two sizing options: a single unit for outage protection and a two-unit configuration for daily cycling.\n\nThe summary is attached. Reference ${ref} if you would like me to hold pricing.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nThe proposal for ${c.company ?? "your project"} is now in your inbox. It includes the equipment schedule, the utility interconnection steps, and the two financing paths we discussed.\n\nNext step is a short call to finalize the roof penetrations and the production date. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nI wanted to keep this on your radar without crowding your inbox. We are holding the pricing on your ${c.product} through the end of the month, and the interconnection queue in ${c.city} is moving faster than it was last quarter.\n\nLet me know if the timing is better in a few weeks. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nThe shade report from your survey is attached. We modeled the western oak at three heights and the ${c.product} still clears the 80% production threshold through the shoulder months.\n\nI highlighted the two array layouts that avoid the afternoon shading. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nI ran three financing scenarios for the ${c.product}: a 12-year loan, a 20-year loan, and a prepaid lease. The monthly figures assume the current incentive value and no dealer fees on the first option.\n\nTake a look when you have a minute. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nYour interconnection application has been submitted to the utility. Approval usually takes two to five weeks, and we will not schedule the install until we have the approval letter in hand.\n\nI will send the approval confirmation as soon as it lands. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nYour annual maintenance visit is scheduled for next Tuesday between 1:00 and 3:00 PM. The technician will clean the array, torque the racking, and review the inverter logs.\n\nNo action needed unless the gate will be locked. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nThank you for the referral — it genuinely means a lot to the team. I have reached out to them and will take good care of the introduction.\n\nAs a thank-you, your monitoring subscription has been extended by twelve months. Reference ${ref}.\n\nWith appreciation,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nI re-ran the battery sizing for your ${c.product} now that we have a full season of production data. The backup load panel can carry the refrigerator, furnace, and network equipment for roughly eighteen hours.\n\nLet me know if you want to review the load list. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
  (c: ContentContext, ref: string) =>
    `Hi ${c.firstName},\n\nGreat meeting you at the home show. I have your notes on the ${c.product} and the roof orientation, and I will send a preliminary production estimate before our call.\n\nIf you have last year's utility bill handy, that will make the estimate sharper. Reference ${ref}.\n\nBest,\n${c.rep}\nBrightwave Solar`,
];

export function emailContent(rng: Rng, ctx: ContentContext, ref: string) {
  const index = Math.floor(rng() * BODIES.length);
  const subjectIndex = index < SUBJECTS.length ? index : Math.floor(rng() * SUBJECTS.length);
  return { subject: SUBJECTS[subjectIndex](ctx), body: BODIES[index](ctx, ref) };
}

const NOTE_BODIES = [
  (c: ContentContext) => `Walked the property with ${c.firstName}. Main panel is a 200A service with two open breaker spaces, and the roof is a 6-year-old composition shingle. Shading from the western oak is manageable if we keep the array on the south and east planes.`,
  (c: ContentContext) => `${c.firstName} asked about backup power for the well pump. We need the locked rotor amps before sizing the battery, and the load panel will need a dedicated critical-loads subpanel.`,
  (c: ContentContext) => `Reviewed the utility bill history for ${c.company ?? "the property"}. Average usage is high for the square footage, suggesting the HVAC setpoints and the older water heater are the biggest loads. Recommended the ${c.product} plus a smart thermostat.`,
  (c: ContentContext) => `Site visit notes: driveway is narrow but a 24-foot trailer can reach the back of the property. Roof access is clear. The homeowner prefers a black-on-black panel and wants the conduit run inside the garage.`,
  (c: ContentContext) => `${c.firstName} is comparing two bids and wants the production guarantee in writing. I explained the difference between estimated and guaranteed production and sent the warranty summary.`,
  (c: ContentContext) => `Left the proposal packet at the front desk for ${c.company ?? c.lastName}. The facilities manager will circulate it to the board and expects a decision after the next meeting.`,
  (c: ContentContext) => `Discussed adding EV charging to the ${c.product}. The garage subpanel is fed with 6 AWG copper, so a 48A charger will work if we derate to 40A. Quoted the load-management option as an alternative.`,
  (c: ContentContext) => `${c.firstName} mentioned a planned reroof in the spring. We agreed to keep the current design on hold and revisit after the roofing contract is signed; the crew can set the mounting hardware during the reroof.`,
  (c: ContentContext) => `Reviewed the monitoring portal with ${c.firstName}. Production is tracking 4% above the model, and the one inverter string that dropped offline last month has been stable since the firmware update.`,
  (c: ContentContext) => `Financing conversation: ${c.firstName} prefers no monthly payment increase. The 20-year option lands within $9 of the current utility average, and the prepaid lease is attractive if they plan to stay past year eight.`,
  (c: ContentContext) => `Confirmed the interconnection timeline with the utility. The application is in the engineering review queue, and the customer service rep expects an approval letter within three weeks.`,
  (c: ContentContext) => `${c.firstName} asked us to coordinate with the roofer and the electrician on the same day. Both trades are available on the second Tuesday, so I put a hold on the calendar.`,
];

export function noteContent(rng: Rng, ctx: ContentContext) {
  return NOTE_BODIES[Math.floor(rng() * NOTE_BODIES.length)](ctx);
}

const CALL_OUTCOMES = ["Connected", "Left voicemail", "No answer", "Bad timing", "Callback scheduled"];

const CALL_NOTES = [
  (c: ContentContext) => `Spoke with ${c.firstName} for about twelve minutes. Confirmed the budget range and the decision timeline. They want the ${c.product} proposal revised with a smaller battery.`,
  (c: ContentContext) => `Voicemail left for ${c.firstName} covering the site survey window and the utility paperwork. Follow-up text sent as well.`,
  (c: ContentContext) => `${c.firstName} called back to confirm the appointment. They asked whether the crew can avoid the side yard where the dog runs, and I noted it for the install lead.`,
  (c: ContentContext) => `Discussion with ${c.company ?? c.lastName} about the roof warranty. Their roofer needs to sign off on the penetrations before we schedule. I will send the detail sheet.`,
  (c: ContentContext) => `${c.firstName} is ready to move forward but wants to review the financing disclosure overnight. Scheduled a call for Thursday morning to sign.`,
  (c: ContentContext) => `Quick call about the monitoring alert. The inverter needed a firmware update and is back online; no truck roll required.`,
  (c: ContentContext) => `${c.firstName} asked about the production guarantee and the panel warranty length. Answered both and emailed the warranty documents after the call.`,
  (c: ContentContext) => `Tried to reach ${c.firstName} twice today. No answer, no voicemail box configured. I will try again later in the week and send an email in the meantime.`,
];

export function callContent(rng: Rng, ctx: ContentContext) {
  const outcome = pick(rng, CALL_OUTCOMES);
  return {
    outcome,
    body: CALL_NOTES[Math.floor(rng() * CALL_NOTES.length)](ctx),
    duration: outcome === "Connected" ? 8 + Math.floor(rng() * 30) : outcome === "Left voicemail" ? 1 : 0,
  };
}

const MEETING_TITLES = [
  "Roof and electrical walkthrough",
  "Proposal review with decision makers",
  "Battery sizing review",
  "Interconnection paperwork signing",
  "Post-install monitoring walkthrough",
  "Commercial site survey",
  "Financing consultation",
];

const MEETING_NOTES = [
  (c: ContentContext) => `Met ${c.firstName} on site. Reviewed array placement, main panel capacity, and the conduit path. Customer approved the layout and asked for the proposal by Friday.`,
  (c: ContentContext) => `Virtual meeting with the ${c.company ?? "customer"} team. Walked through the production model, the incentive assumptions, and the installation schedule. The board will vote next week.`,
  (c: ContentContext) => `Reviewed the battery load panel with ${c.firstName}. Confirmed the critical circuits and agreed on the backup duration target.`,
  (c: ContentContext) => `Signed the interconnection paperwork and reviewed the install-day checklist. Customer will clear the garage bay and move the cars the night before.`,
  (c: ContentContext) => `Walkthrough of the monitoring app and the first-month production report. ${c.firstName} is happy with the output and asked about adding EV charging later this year.`,
];

export function meetingContent(rng: Rng, ctx: ContentContext) {
  return {
    title: pick(rng, MEETING_TITLES),
    body: MEETING_NOTES[Math.floor(rng() * MEETING_NOTES.length)](ctx),
    duration: 30 + Math.floor(rng() * 5) * 15,
  };
}

export const TICKET_TEMPLATES: Record<string, string[]> = {
  "Product issue": [
    "Inverter offline after grid outage",
    "Battery not charging past 80%",
    "Monitoring portal shows no production",
    "EV charger faults during scheduled charge",
    "Microinverters clipping at midday",
    "System production dropped after firmware update",
    "Battery backup did not engage during outage",
    "Panel-level monitoring missing two modules",
  ],
  "Billing issue": [
    "Question about monitoring subscription invoice",
    "Duplicate payment on October invoice",
    "Financing statement does not match contract",
    "Sales tax charged on battery installation",
    "Invoice address needs to be updated",
  ],
  "Feature request": [
    "Request export of daily production history",
    "Add a second user to the monitoring account",
    "Battery backup mode scheduling request",
    "Alert thresholds for production drops",
  ],
  "General inquiry": [
    "Timeline for annual panel cleaning",
    "Warranty transfer on home sale",
    "Adding a second battery later this year",
    "How to read the true-up statement",
    "Request for a copy of the as-built drawings",
  ],
};

export const TICKET_DESCRIPTIONS = [
  "Customer reports the issue began after a brief utility outage. They have already tried power cycling the equipment and the monitoring app still shows the fault.",
  "Customer called the support line and provided photos of the equipment label and the monitoring screen. They would like a callback with next steps.",
  "The customer is planning a home sale and needs documentation before closing. Please confirm what can be transferred to the new owner.",
  "This came in through the website chat on a Sunday evening. The customer is asking whether this is expected behavior or something we need to inspect.",
  "Customer would like this reviewed before the next billing cycle. They have been a customer for three years and are otherwise happy with the system.",
];

export const CONVERSATION_SUBJECTS = [
  "Question about my production numbers",
  "Battery install timeline",
  "Invoice for monitoring subscription",
  "Rescheduling the site survey",
  "Adding EV charging to my quote",
  "Warranty paperwork for a home sale",
  "System went offline yesterday",
  "Commercial proposal follow-up",
  "Question about the true-up statement",
  "Roof warranty and penetrations",
  "Request for a referral credit",
  "Monitoring app login issue",
  "Quote for a second battery",
  "Install day parking instructions",
];

export const INBOUND_MESSAGES = [
  "Hi — I noticed our production dropped by about 20% this week compared to last month. Is that just the weather, or should someone take a look?",
  "Thanks for the proposal. My partner wants to know whether the battery can be added later without redoing the whole system.",
  "I got the invoice for the monitoring subscription but thought that was included for the first year. Can you confirm?",
  "We need to move the site survey to next week if possible. Something came up at work on the original day.",
  "Is it possible to add a level 2 charger to the quote? We just bought an EV and the 120V outlet is not going to cut it.",
  "We are selling the house in April. What paperwork do we need to transfer the warranty and the monitoring account?",
  "The app says the system is offline since yesterday afternoon. The breaker in the garage looks fine. What should I check?",
  "Following up on the proposal you sent for the warehouse. Our CFO has two questions about the financing terms.",
  "Our true-up statement shows a charge even though the app says we exported more than we used. Can you help me understand it?",
  "My roofer is asking what kind of flashing you use at the penetrations. Can you send the detail?",
  "A neighbor asked who installed our system. Do you have a referral program?",
  "I changed phones and cannot get into the monitoring app. The reset email never arrived.",
  "We would like pricing for a second battery before the end of the year.",
  "Where should the crew park on install day? The driveway is shared with the neighbor.",
];

export const OUTBOUND_MESSAGES = [
  "Thanks for flagging this. Seasonal production swings are normal, but a 20% drop is worth a look. I pulled the inverter logs and everything is reporting — I will send a production comparison this afternoon.",
  "Great question. The system is designed so a battery can be added later without replacing the inverter or the array wiring. I will send a one-page summary you can share.",
  "Monitoring is included for the first twelve months, then billed annually. I will credit the current invoice and move you to the annual plan you prefer.",
  "No problem at all — I have moved the survey to Thursday at 10:00 AM. The technician will call thirty minutes before arrival.",
  "Absolutely. I added a 48A charger with load management to your proposal. The revised estimate is attached and the installation can happen on the same visit.",
  "Congratulations on the sale. We will prepare a warranty transfer letter and a monitoring account transfer form, both of which the title company can include in the closing package.",
  "Thanks for checking the breaker. Since the app still shows offline, I have opened a service ticket and our technician will reach out within one business day.",
  "I have answers to both questions and a revised financing comparison. Would Tuesday at 2:00 PM work for a short call with your CFO?",
  "Happy to explain. The true-up compares net exports against the annual true-up period, which does not close until your anniversary month. I will send the breakdown.",
  "Our standard detail uses a double-flashed curb mount with butyl sealant. I have attached the roofing detail sheet your roofer requested.",
  "We do. Referrals receive a monitoring credit once the new installation is complete. Send me their name and I will reach out.",
  "I have reset the monitoring access and sent a fresh invitation to your current email. If it does not arrive in ten minutes, check the spam folder and let me know.",
  "I can hold current battery pricing through the end of the month. The two-unit configuration is the better fit if you want whole-home backup.",
  "The crew will park along the street and keep the shared driveway clear. We only need the garage bay for staging, usually from 8:00 AM to 2:00 PM.",
];

export const SEQUENCE_DEFINITIONS = [
  {
    name: "Residential quote follow-up",
    description: "Five-touch follow-up for homeowner quotes sent in the last two weeks.",
    steps: [
      { type: "automated_email", subject: "Your solar estimate for {{contact.city}}", delayDays: 0 },
      { type: "automated_email", subject: "Quick question about your roof", delayDays: 3 },
      { type: "call_task", taskTitle: "Call about the proposal", delayDays: 5 },
      { type: "automated_email", subject: "Financing options and next steps", delayDays: 8 },
      { type: "manual_email", subject: "Checking back in", delayDays: 14 },
    ],
  },
  {
    name: "Commercial outreach, warehouses",
    description: "Six-step outbound sequence for warehouse and logistics facilities.",
    steps: [
      { type: "automated_email", subject: "Quick question about {{company.name}}'s energy costs", delayDays: 0 },
      { type: "automated_email", subject: "Warehouse rooftop solar in Sacramento", delayDays: 4 },
      { type: "call_task", taskTitle: "Call the facilities manager", delayDays: 7 },
      { type: "automated_email", subject: "Case study: cold storage solar", delayDays: 11 },
      { type: "general_task", taskTitle: "Send the commercial site survey checklist", delayDays: 15 },
      { type: "manual_email", subject: "Checking back in on {{company.name}}", delayDays: 21 },
    ],
  },
  {
    name: "Post-install check-in",
    description: "Three-touch check-in during the first ninety days after activation.",
    steps: [
      { type: "automated_email", subject: "How is your system performing?", delayDays: 7 },
      { type: "call_task", taskTitle: "First-month production check-in call", delayDays: 30 },
      { type: "automated_email", subject: "Your first production report", delayDays: 60 },
    ],
  },
  {
    name: "Battery add-on offer",
    description: "Four-step offer for existing solar customers without storage.",
    steps: [
      { type: "automated_email", subject: "Add a home battery to your system", delayDays: 0 },
      { type: "automated_email", subject: "Battery sizing for {{contact.city}} homes", delayDays: 5 },
      { type: "call_task", taskTitle: "Battery sizing call", delayDays: 9 },
      { type: "manual_email", subject: "Holding battery pricing for you", delayDays: 16 },
    ],
  },
] as const;

export const TEMPLATE_DEFINITIONS = [
  {
    name: "Solar estimate follow-up",
    subject: "Your solar estimate for {{contact.city}}",
    category: "Sales follow-up",
    body: "Hi {{contact.first_name}},\n\nAttached is the estimate for your home in {{contact.city}}. It includes the equipment, permits, and installation, and reflects the roof layout from our survey.\n\nHappy to walk through the numbers whenever you have fifteen minutes.\n\nBest,\nBrightwave Solar",
  },
  {
    name: "Commercial energy costs",
    subject: "Quick question about {{company.name}}'s energy costs",
    category: "Outbound",
    body: "Hi {{contact.first_name}},\n\nI work with commercial facilities around {{contact.city}} on rooftop solar and storage. Most of the warehouses we survey in {{company.name}}'s size range are spending 30–40% more on demand charges than they need to.\n\nWould a fifteen-minute call next week be useful?\n\nBest,\nBrightwave Solar",
  },
  {
    name: "Site survey confirmation",
    subject: "Confirming your site survey",
    category: "Operations",
    body: "Hi {{contact.first_name}},\n\nYour site survey is confirmed. The technician will arrive between 9:00 and 11:00 AM, walk the roof and main panel, and take shade readings.\n\nPlease leave access to the garage and the electrical panel. If anything changes, just reply here.\n\nSee you soon,\nBrightwave Solar",
  },
  {
    name: "Performance check-in",
    subject: "How is your system performing?",
    category: "Customer success",
    body: "Hi {{contact.first_name}},\n\nNow that your system has been running for a few months, I wanted to check in. The monitoring portal shows steady production, and I am happy to review the first report with you.\n\nLet me know if you have any questions about the app or the inverter alerts.\n\nWarmly,\nBrightwave Solar",
  },
  {
    name: "Battery add-on",
    subject: "Add a home battery to your system",
    category: "Sales follow-up",
    body: "Hi {{contact.first_name}},\n\nEvening rates have climbed again this year, and a home battery would cover most of your 5–9 PM usage. I put together two sizing options for your existing system.\n\nWould you like me to hold current pricing while you review them?\n\nBest,\nBrightwave Solar",
  },
  {
    name: "Proposal next steps",
    subject: "Proposal sent: next steps",
    category: "Sales follow-up",
    body: "Hi {{contact.first_name}},\n\nThe proposal for {{company.name}} is in your inbox. It covers the equipment schedule, interconnection steps, and the financing paths we discussed.\n\nNext step is a short call to finalize the roof penetrations and the production date.\n\nBest,\nBrightwave Solar",
  },
  {
    name: "Checking back in",
    subject: "Checking back in",
    category: "Nurture",
    body: "Hi {{contact.first_name}},\n\nI wanted to keep this on your radar without crowding your inbox. We are holding pricing through the end of the month, and the interconnection queue in {{contact.city}} is moving faster than it was last quarter.\n\nLet me know if the timing is better in a few weeks.\n\nBest,\nBrightwave Solar",
  },
  {
    name: "Referral thank-you",
    subject: "Thank you for the referral",
    category: "Customer success",
    body: "Hi {{contact.first_name}},\n\nThank you for the referral — it genuinely means a lot to the team. I have reached out to them and will take good care of the introduction.\n\nAs a thank-you, your monitoring subscription has been extended by twelve months.\n\nWith appreciation,\nBrightwave Solar",
  },
] as const;
