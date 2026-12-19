import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database";
import { searchRepository } from "./search.repository";
import { haversineKm } from "./location";
import { rankProvider } from "./ranking";
import { availableAt } from "../bookings/booking.validation";
import { geocodeAddress } from "./geocoder";
import { semanticServiceScore } from "./semantic-service";
import { AppError } from "../../common/errors/app-error";
export const searchRouter = Router();
searchRouter.get("/", async (req, res, next) => {
  try {
    const q = z
      .object({
        address: z.string().trim().min(5).optional(),
        latitude: z.coerce.number().min(-90).max(90).optional(),
        longitude: z.coerce.number().min(-180).max(180).optional(),
        distanceKm: z.coerce.number().positive().max(200).default(50),
        serviceId: z.string().uuid().optional(),
        query: z.string().trim().max(100).optional(),
        preferredAt: z.iso.datetime().optional(),
      })
      .parse(req.query);
    if (!q.address && (q.latitude === undefined || q.longitude === undefined))
      throw new AppError(400, "Enter a service address");
    const origin = q.address ? await geocodeAddress(q.address) : { latitude: q.latitude!, longitude: q.longitude!, locality: "", normalizedAddress: "" };
    const providers = await searchRepository.approved(q.serviceId);
    const result = providers
      .filter(
        (p) =>
          p.latitude !== null &&
          p.longitude !== null &&
          p.user.status === "ACTIVE",
      )
      .map((p) => {
        const serviceMatch = semanticServiceScore(q.query ?? "", p.services.filter(s => s.active).map(s => `${s.service.name} ${s.description ?? ""}`));
        const distance = haversineKm(origin, {
            latitude: p.latitude!,
            longitude: p.longitude!,
          }),
          avg = p.reviews.length
            ? p.reviews.reduce((s, r) => s + r.rating, 0) / p.reviews.length
            : 2.5;
        const bookings = p.bookings,
          finished = bookings.filter((b) =>
            ["COMPLETED", "REVIEWED"].includes(b.status),
          ).length,
          terminal = bookings.filter((b) =>
            [
              "COMPLETED",
              "REVIEWED",
              "CANCELLED_BY_PROVIDER",
              "NO_SHOW",
            ].includes(b.status),
          ).length;
        const response = bookings.length
            ? (100 * bookings.filter((b) => b.status !== "PENDING").length) /
              bookings.length
            : 50,
          completion = terminal ? (100 * finished) / terminal : 50;
        return {
          id: p.id,
          title: p.title,
          description: p.description,
          experienceYears: p.experienceYears,
          languages: p.languages,
          city: p.city,
          locality: p.locality,
          profilePhotoUrl: null,
          identityVerified: p.badges.some((b) => b.type === "IDENTITY_VERIFIED"),
          sameLocality: Boolean(origin.locality && p.locality && origin.locality.toLowerCase() === p.locality.toLowerCase()),
          user: { name: p.user.name },
          services: p.services.filter((s) => s.active),
          availability: p.availability,
          badges: p.badges,
          trustScore: p.trustScore,
          averageRating: avg,
          reviewCount: p.reviews.length,
          distanceKm: Number(distance.toFixed(1)),
          serviceRadiusKm: p.serviceRadiusKm,
          ...rankProvider({
            serviceMatch,
            trustScore: p.trustScore?.score ?? 50,
            distanceScore: Math.max(0, 100 - distance * 4),
            availabilityScore: q.preferredAt
              ? availableAt(p.availability, new Date(q.preferredAt))
                ? 100
                : 0
              : 50,
            ratingScore: avg * 20,
            responseRate: response,
            completionRate: completion,
            verified:
              p.badges.some((b) => b.type === "IDENTITY_VERIFIED") &&
              p.badges.some((b) => b.type === "SKILL_VERIFIED"),
          }),
        };
      })
      .filter((p) => p.rankingScore > 0 && p.distanceKm <= Math.min(q.distanceKm, p.serviceRadiusKm))
      .sort((a, b) => b.rankingScore - a.rankingScore);
    res.json(result);
  } catch (e) {
    next(e);
  }
});
searchRouter.get("/:id", async (req, res, next) => {
  try {
    const p = await prisma.providerProfile.findFirst({
      where: {
        id: String(req.params.id),
        approvedAt: { not: null },
        identityStatus: "APPROVED",
        backgroundStatus: "APPROVED",
        listingPaused: false,
        user: { status: "ACTIVE" },
      },
      select: {
        id: true,
        title: true,
        description: true,
        experienceYears: true,
        languages: true,
        city: true,
        locality: true,
        user: { select: { name: true } },
        services: { where: { active: true }, include: { service: true } },
        availability: true,
        badges: true,
        trustScore: true,
        reviews: {
          where: { moderationStatus: "APPROVED" },
          select: { rating: true, text: true, createdAt: true, booking: { select: { service: { select: { name: true } }, customer: { select: { user: { select: { name: true } } } } } } },
        },
      },
    });
    if (!p) return res.status(404).json({ message: "Provider not found" });
    res.json(p);
  } catch (e) {
    next(e);
  }
});
