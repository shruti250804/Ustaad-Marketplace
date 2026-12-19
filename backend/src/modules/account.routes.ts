import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/database";
import { authenticate } from "../common/middleware/authenticate";
import type { AuthenticatedRequest } from "../common/types/authenticated-request";
import { AppError } from "../common/errors/app-error";
import { geocodeAddress } from "./search/geocoder";
import { refreshProviderApproval } from "./providers/provider.onboarding";
export const accountRouter = Router();
accountRouter.use(authenticate);
const who = (r: any) => (r as AuthenticatedRequest).user!;
accountRouter.get("/dashboard", async (req,res,next)=>{
  try {
    const u=who(req);
    if(u.role!=="CUSTOMER" && u.role!=="PROVIDER") throw new AppError(403,"Marketplace account required");
    const rows=await prisma.booking.findMany({where:u.role==="CUSTOMER"?{customer:{userId:u.id}}:{provider:{userId:u.id}},select:{id:true,status:true,preferredAt:true,finalAmount:true,service:{select:{name:true}}},orderBy:{preferredAt:"desc"}});
    const closed=["COMPLETED","REVIEWED","REJECTED","CANCELLED_BY_CUSTOMER","CANCELLED_BY_PROVIDER","NO_SHOW"];
    const completed=rows.filter(b=>["COMPLETED","REVIEWED"].includes(b.status));
    const now=new Date(); const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
    res.json({total:rows.length,active:rows.filter(b=>!closed.includes(b.status)).length,pending:rows.filter(b=>b.status==="PENDING").length,completed:completed.length,recordedAmount:completed.reduce((sum,b)=>sum+Number(b.finalAmount||0),0),monthBookedAmount:completed.filter(b=>b.preferredAt>=month && b.preferredAt<=now).reduce((sum,b)=>sum+Number(b.finalAmount||0),0),upcoming:rows.filter(b=>!closed.includes(b.status)&&b.preferredAt>=now).reverse().slice(0,4)});
  }catch(e){next(e);}
});
accountRouter.get("/profile", async (req, res, next) => {
  try {
    const u = await prisma.user.findUniqueOrThrow({
      where: { id: who(req).id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        phoneVerifiedAt: true,
        customerProfile: { include: { addresses: true } },
        providerProfile: {
          include: {
            services: true,
            availability: true,
            badges: true,
            verifications: { include: { metadata: true } },
            trustScore: true,
          },
        },
      },
    });
    res.json(u);
  } catch (e) {
    next(e);
  }
});
accountRouter.put("/profile", async (req, res, next) => {
  try {
    const d = z
      .object({ name: z.string().trim().min(2).max(100) })
      .parse(req.body);
    const result=await prisma.$transaction(async tx=>{
      const current=await tx.user.findUniqueOrThrow({where:{id:who(req).id},include:{customerProfile:true,providerProfile:true}});
      const profile=current.customerProfile??current.providerProfile;
      if(profile) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${profile.id}))`;
        const latest=current.role==="CUSTOMER"?await tx.customerProfile.findUnique({where:{id:profile.id}}):await tx.providerProfile.findUnique({where:{id:profile.id}});
        if(d.name!==current.name && ["PENDING","APPROVED"].includes(latest?.identityStatus??"")) throw new AppError(409,"Identity is under review or approved. Contact support before changing your verified name.");
      }
      return tx.user.update({where:{id:who(req).id},data:d,select:{id:true,name:true}});
    });
    res.json(result);
  } catch (e) {
    next(e);
  }
});
const address = z.object({
  label: z.string().min(1),
  line1: z.string().min(3),
  city: z.string().min(2),
  state: z.string().min(2),
  postalCode: z.string().min(3),
});
accountRouter.post("/addresses", async (req, res, next) => {
  try {
    const p = await prisma.customerProfile.findUnique({
      where: { userId: who(req).id },
    });
    if (!p) throw new AppError(403, "Customer account required");
    const input = address.parse(req.body);
    const location = await geocodeAddress(`${input.line1}, ${input.city}, ${input.state} ${input.postalCode}`);
    res.status(201).json(
      await prisma.address.create({
        data: { ...input, latitude: location.latitude, longitude: location.longitude, customerProfileId: p.id },
      }),
    );
  } catch (e) {
    next(e);
  }
});
accountRouter.delete("/addresses/:id", async (req, res, next) => {
  try {
    await prisma.address.deleteMany({
      where: {
        id: String(req.params.id),
        customerProfile: { userId: who(req).id },
      },
    });
    res.sendStatus(204);
  } catch (e) {
    next(e);
  }
});
async function provider(id: string) {
  const p = await prisma.providerProfile.findUnique({ where: { userId: id } });
  if (!p) throw new AppError(403, "Provider account required");
  return p;
}
accountRouter.put("/services/:serviceId", async (req, res, next) => {
  try {
    const p = await provider(who(req).id),
      d = z
        .object({
          startingPrice: z.number().min(0).max(99999999),
          description: z.string().max(2000).default(""),
          active: z.boolean().default(true),
        })
        .parse(req.body);
    const saved = await prisma.providerService.upsert({
      where: {
        providerId_serviceId: {
          providerId: p.id,
          serviceId: String(req.params.serviceId),
        },
      },
      create: {
        ...d,
        providerId: p.id,
        serviceId: String(req.params.serviceId),
      },
      update: d,
    });
    await refreshProviderApproval(p.userId);
    res.json(saved);
  } catch (e) {
    next(e);
  }
});
accountRouter.post("/services/custom", async (req, res, next) => {
  try {
    const p = await provider(who(req).id);
    const d = z.object({
      name: z.string().trim().min(2).max(80),
      startingPrice: z.number().min(0).max(99999999),
      description: z.string().trim().max(2000).default(""),
    }).parse(req.body);
    const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const category = await prisma.serviceCategory.upsert({
      where: { slug: "community-services" },
      create: { name: "Community Services", slug: "community-services" },
      update: {},
    });
    const service = await prisma.service.upsert({
      where: { categoryId_slug: { categoryId: category.id, slug } },
      create: { categoryId: category.id, name: d.name, slug },
      update: {},
    });
    const saved = await prisma.providerService.upsert({
      where: { providerId_serviceId: { providerId: p.id, serviceId: service.id } },
      create: { providerId: p.id, serviceId: service.id, startingPrice: d.startingPrice, description: d.description },
      update: { startingPrice: d.startingPrice, description: d.description, active: true },
      include: { service: true },
    });
    await refreshProviderApproval(p.userId);
    res.status(201).json(saved);
  } catch (e) { next(e); }
});
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
accountRouter.put("/availability", async (req, res, next) => {
  try {
    const p = await provider(who(req).id),
      d = z
        .array(
          z
            .object({
              weekday: z.number().int().min(0).max(6),
              startTime: time,
              endTime: time,
              enabled: z.boolean().default(true),
            })
            .refine(
              (x) => x.startTime < x.endTime,
              "End time must follow start time",
            ),
        )
        .max(21)
        .parse(req.body);
    await prisma.$transaction([
      prisma.providerAvailability.deleteMany({ where: { providerId: p.id } }),
      prisma.providerAvailability.createMany({
        data: d.map((x) => ({ ...x, providerId: p.id })),
      }),
    ]);
    await refreshProviderApproval(p.userId);
    res.json(d);
  } catch (e) {
    next(e);
  }
});
accountRouter.put("/listing", async (req, res, next) => {
  try {
    const p = await provider(who(req).id),
      d = z.object({ listingPaused: z.boolean() }).parse(req.body);
    if (!d.listingPaused && (p.identityStatus !== "APPROVED" || p.backgroundStatus !== "APPROVED")) throw new AppError(403,"Provider identity and background approval required before going live");
    res.json(
      await prisma.providerProfile.update({ where: { id: p.id }, data: d }),
    );
  } catch (e) {
    next(e);
  }
});
accountRouter.get("/reviews", async (req, res, next) => {
  try {
    const p = await provider(who(req).id);
    res.json(
      await prisma.review.findMany({
        where: { providerId: p.id, moderationStatus: "APPROVED" },
        include: { booking: { include: { service: true, customer: { include: { user: { select: { name: true } } } } } } },
        orderBy: { createdAt: "desc" },
      }),
    );
  } catch (e) {
    next(e);
  }
});
accountRouter.get("/trust-history", async (req, res, next) => {
  try {
    const p = await provider(who(req).id);
    res.json(
      await prisma.trustScoreHistory.findMany({
        where: { providerId: p.id },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
  } catch (e) {
    next(e);
  }
});
accountRouter.get("/notifications", async (req, res, next) => {
  try {
    res.json(
      await prisma.notification.findMany({
        where: { userId: who(req).id },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
  } catch (e) {
    next(e);
  }
});
accountRouter.post("/notifications/:id/read", async (req, res, next) => {
  try {
    await prisma.notification.updateMany({
      where: { id: String(req.params.id), userId: who(req).id },
      data: { readAt: new Date() },
    });
    res.sendStatus(204);
  } catch (e) {
    next(e);
  }
});
accountRouter.post("/complaints", async (req, res, next) => {
  try {
    const u = who(req),
      d = z
        .object({
          bookingId: z.string().uuid(),
          reason: z.string().trim().min(10).max(4000),
        })
        .parse(req.body),
      b = await prisma.booking.findUnique({
        where: { id: d.bookingId },
        include: { customer: true, provider: true },
      });
    if (!b || ![b.customer.userId, b.provider.userId].includes(u.id))
      throw new AppError(403, "Not your booking");
    if (!["COMPLETED", "REVIEWED", "DISPUTED"].includes(b.status))
      throw new AppError(409, "A complaint can be raised after service completion");
    res
      .status(201)
      .json(
        await prisma.complaint.create({ data: { ...d, reporterId: u.id } }),
      );
  } catch (e) {
    next(e);
  }
});
accountRouter.get("/complaints", async (req, res, next) => {
  try {
    res.json(
      await prisma.complaint.findMany({
        where: { reporterId: who(req).id },
        orderBy: { createdAt: "desc" },
      }),
    );
  } catch (e) {
    next(e);
  }
});
