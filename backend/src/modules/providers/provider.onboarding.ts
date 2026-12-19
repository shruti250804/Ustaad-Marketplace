import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/database";

type Db = Prisma.TransactionClient;

/**
 * A provider becomes listed automatically once onboarding is complete:
 * verified phone, professional profile with a geocoded address, at least one
 * active service and at least one enabled working-hour window.
 *
 * Photo ID and selfie review is required. Skill certificates remain optional.
 * Suspended or deleted
 * accounts are never re-activated here.
 */
export async function refreshProviderApproval(
  userId: string,
  db: Db = prisma,
): Promise<{ approved: boolean } | null> {
  const p = await db.providerProfile.findUnique({
    where: { userId },
    include: { user: true, services: true, availability: true },
  });
  if (!p || p.user.deletedAt) return null;
  if (p.user.status === "SUSPENDED" || p.user.status === "DELETED") return null;

  const ready = Boolean(
    p.user.phoneVerifiedAt &&
      p.identityStatus === "APPROVED" &&
      p.backgroundStatus === "APPROVED" &&
      p.title &&
      p.description &&
      p.latitude !== null &&
      p.longitude !== null &&
      p.services.some((s) => s.active) &&
      p.availability.some((a) => a.enabled),
  );

  if (ready) {
    if (!p.approvedAt)
      await db.providerProfile.update({
        where: { id: p.id },
        data: { approvedAt: new Date() },
      });
    if (p.user.status !== "ACTIVE")
      await db.user.update({ where: { id: userId }, data: { status: "ACTIVE" } });
  } else {
    if (p.approvedAt)
      await db.providerProfile.update({
        where: { id: p.id },
        data: { approvedAt: null },
      });
    const status = p.title && p.description ? "VERIFICATION_REQUIRED" : "PROFILE_INCOMPLETE";
    if (p.user.status !== status)
      await db.user.update({ where: { id: userId }, data: { status } });
  }
  return { approved: ready };
}
