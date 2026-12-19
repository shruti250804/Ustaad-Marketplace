import { prisma } from "../../config/database";
import { refreshProviderApproval } from "./provider.onboarding";
export const providerRepository = {
  findByUser: (userId: string) =>
    prisma.providerProfile.findUnique({
      where: { userId },
      include: {
        services: { include: { service: true } },
        availability: true,
        badges: true,
        trustScore: true,
      },
    }),
  complete: (
    userId: string,
    data: {
      title: string;
      description: string;
      experienceYears: number;
      languages: string[];
      city: string;
      addressText: string;
      locality: string;
      profilePhotoUrl?: string;
      latitude: number;
      longitude: number;
      serviceRadiusKm: number;
    },
  ) =>
    prisma.$transaction(async (tx) => {
      const profile = await tx.providerProfile.update({
        where: { userId },
        data,
      });
      await refreshProviderApproval(userId, tx);
      return tx.providerProfile.findUniqueOrThrow({ where: { id: profile.id } });
    }),
};
