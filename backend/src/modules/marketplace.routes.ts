import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/database";
import { authenticate } from "../common/middleware/authenticate";
import { authorize } from "../common/middleware/authorize";
import { AppError } from "../common/errors/app-error";
import type { AuthenticatedRequest } from "../common/types/authenticated-request";
import { availableAt, occupied } from "./bookings/booking.validation";
export const marketplaceRouter=Router();
marketplaceRouter.use(authenticate,authorize("CUSTOMER"));
const userId=(r:any)=>(r as AuthenticatedRequest).user!.id;
const id=z.string().uuid();
async function customer(u:string){return prisma.customerProfile.findUniqueOrThrow({where:{userId:u}});}
marketplaceRouter.get("/saved",async(req,res,next)=>{try{
  const c=await customer(userId(req));
  res.json(await prisma.savedProvider.findMany({where:{customerId:c.id},include:{provider:{select:{id:true,title:true,city:true,listingPaused:true,approvedAt:true,identityStatus:true,user:{select:{name:true,status:true}},services:{where:{active:true,service:{category:{active:true}}},select:{startingPrice:true,service:{select:{name:true}}}}}}},orderBy:{createdAt:"desc"},take:100}));
}catch(e){next(e);}});
marketplaceRouter.put("/saved/:id",async(req,res,next)=>{try{
  const c=await customer(userId(req)),providerId=id.parse(req.params.id);
  const p=await prisma.providerProfile.findFirst({where:{id:providerId,approvedAt:{not:null},identityStatus:"APPROVED",backgroundStatus:"APPROVED",listingPaused:false,user:{status:"ACTIVE"}}});
  if(!p)throw new AppError(404,"Professional is unavailable");
  await prisma.savedProvider.upsert({where:{customerId_providerId:{customerId:c.id,providerId}},create:{customerId:c.id,providerId},update:{}});
  res.sendStatus(204);
}catch(e){next(e);}});
marketplaceRouter.delete("/saved/:id",async(req,res,next)=>{try{
  const c=await customer(userId(req));await prisma.savedProvider.deleteMany({where:{customerId:c.id,providerId:id.parse(req.params.id)}});res.sendStatus(204);
}catch(e){next(e);}});
marketplaceRouter.post("/bookings/:id/reschedule",async(req,res,next)=>{try{
  const c=await customer(userId(req)),bookingId=id.parse(req.params.id),d=z.object({preferredAt:z.iso.datetime()}).parse(req.body),date=new Date(d.preferredAt);
  const result=await prisma.$transaction(async tx=>{
    const first=await tx.booking.findFirst({where:{id:bookingId,customerId:c.id},select:{providerId:true}});
    if(!first)throw new AppError(404,"Booking not found");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${first.providerId}))`;
    const b=await tx.booking.findFirstOrThrow({where:{id:bookingId,customerId:c.id},include:{provider:{include:{availability:true,user:true}}}});
    if(b.status!=="PENDING")throw new AppError(409,"Only requests awaiting acceptance can be rescheduled");
    if(b.provider.identityStatus!=="APPROVED"||b.provider.backgroundStatus!=="APPROVED"||!b.provider.approvedAt||b.provider.listingPaused||b.provider.user.status!=="ACTIVE"||date<=new Date()||!availableAt(b.provider.availability,date))throw new AppError(409,"Choose a future time within the professional’s availability");
    if(await tx.booking.count({where:{id:{not:b.id},providerId:b.providerId,status:{in:[...occupied]},preferredAt:{gt:new Date(date.getTime()-3600000),lt:new Date(date.getTime()+3600000)}}}))throw new AppError(409,"That appointment slot is unavailable");
    const updated=await tx.booking.update({where:{id:b.id,status:"PENDING",preferredAt:b.preferredAt},data:{preferredAt:date,statusHistory:{create:{fromStatus:"PENDING",toStatus:"PENDING",actorId:userId(req),note:`Appointment changed to ${date.toISOString()}`}}}});
    await tx.notification.create({data:{userId:b.provider.userId,title:"Appointment changed",body:`Booking ${b.id.slice(0,8)}: ${date.toISOString()}`}});return updated;
  });res.json(result);
}catch(e){next(e);}});
