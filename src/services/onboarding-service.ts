import type { Prisma } from "@prisma/client";
import { HttpError } from "../lib/http-error.js";

export const documentKinds = ["IDENTITY", "BACKGROUND", "TAX_FORMS", "AGREEMENT"] as const;

export const staffDocumentSummary = {
  id: true, documentType: true, status: true, createdAt: true, reviewedAt: true, reviewNotes: true
} as const;

export async function lockStaffOnboarding(tx: Prisma.TransactionClient, staffId: string) {
  const [staff] = await tx.$queryRaw<Array<{ present: number }>>`
    SELECT 1 AS present FROM dbo.staff_profiles WITH (UPDLOCK, HOLDLOCK)
    WHERE id = CONVERT(uniqueidentifier, ${staffId})
  `;
  if (!staff) throw new HttpError(404, "Staff profile not found.", "NOT_FOUND");
}

export async function updateOnboardingProgress(tx: Prisma.TransactionClient, staffId: string) {
  const required = await tx.onboardingTask.findMany({ where: { isRequired: true }, select: { id: true } });
  const completed = await tx.staffOnboardingProgress.count({
    where: { staffId, taskId: { in: required.map(({ id }) => id) }, status: "Completed" }
  });
  await tx.staffProfile.update({
    where: { id: staffId }, data: { onboardingPercent: required.length ? Math.round(100 * completed / required.length) : 100 }
  });
}

export function matchesDocumentHeader(file: Uint8Array, mimeType: string) {
  const bytes = Buffer.from(file);
  if (mimeType === "application/pdf") return bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (mimeType === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return mimeType === "image/jpeg" && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
}
