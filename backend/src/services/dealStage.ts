import { prisma } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { DEAL_LOST_REASONS } from "../seed/dataset";
import { createActivity } from "./activity";

export async function changeDealStage(options: {
  dealId: string;
  stageId: string;
  userId: string;
  lostReason?: string | null;
}) {
  const deal = await prisma.deal.findFirst({
    where: { id: options.dealId, deletedAt: null },
    include: { stage: true, companies: true, primaryContact: true },
  });
  if (!deal) throw new HttpError(404, "That deal could not be found.");

  const stage = await prisma.pipelineStage.findFirst({
    where: { id: options.stageId, pipelineId: deal.pipelineId },
  });
  if (!stage) throw new HttpError(400, "That stage is not part of this pipeline.");

  if (deal.stageId === stage.id) {
    return { deal, changed: false };
  }

  let lostReason = deal.lostReason;
  if (stage.isClosedLost) {
    if (!options.lostReason || !(DEAL_LOST_REASONS as readonly string[]).includes(options.lostReason)) {
      throw new HttpError(400, "Choose a reason when marking a deal closed lost.");
    }
    lostReason = options.lostReason;
  } else {
    lostReason = null;
  }

  const now = new Date();
  const updated = await prisma.deal.update({
    where: { id: deal.id },
    data: {
      stageId: stage.id,
      lostReason,
      closedAt: stage.isClosedWon || stage.isClosedLost ? now : null,
      closeDate: stage.isClosedWon ? now : deal.closeDate,
      userModified: true,
    },
  });

  const associations: { recordType: "deal" | "contact" | "company"; recordId: string }[] = [
    { recordType: "deal", recordId: deal.id },
    { recordType: "contact", recordId: deal.primaryContactId },
  ];
  for (const company of deal.companies) {
    associations.push({ recordType: "company", recordId: company.companyId });
  }

  await createActivity({
    type: "stage_change",
    title: `Stage changed to ${stage.name}`,
    body:
      `Deal moved from ${deal.stage.name} to ${stage.name} (${stage.probability}% probability).` +
      (lostReason ? ` Reason: ${lostReason}.` : ""),
    ownerId: options.userId,
    associations,
    meta: { from: deal.stage.name, to: stage.name, amount: updated.amount, probability: stage.probability },
  });

  return { deal: updated, changed: true };
}
