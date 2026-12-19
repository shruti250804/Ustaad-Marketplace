import { Prisma } from "@prisma/client";
import { assessIdentity } from "../../integrations/ai-service/identity.client";
import { Router } from "express";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { authenticate } from "../../common/middleware/authenticate";
import { authorize } from "../../common/middleware/authorize";
import { AppError } from "../../common/errors/app-error";
import type { AuthenticatedRequest } from "../../common/types/authenticated-request";
const actor = (req:any) => (req as AuthenticatedRequest).user!.id;
const key = () => {
  if (/^[a-f0-9]{64}$/i.test(env.IDENTITY_ENCRYPTION_KEY)) return Buffer.from(env.IDENTITY_ENCRYPTION_KEY,"hex");
  if (env.NODE_ENV === "production") throw new AppError(503,"Identity storage is not configured");
  return createHash("sha256").update("local-demo-only:"+env.JWT_ACCESS_SECRET).digest();
};
function seal(bytes:Buffer) {
  const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",key(),iv);
  return Buffer.concat([iv,c.update(bytes),c.final(),c.getAuthTag()]).toString("base64");
}
function open(value:string) {
  const b=Buffer.from(value,"base64"), d=createDecipheriv("aes-256-gcm",key(),b.subarray(0,12));
  d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]);
}
const image=z.object({mime:z.enum(["image/jpeg","image/png"]),base64:z.string().min(20).max(2800000)});
function bytes(input:z.infer<typeof image>) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input.base64)) throw new AppError(400,"Invalid image encoding");
  const b=Buffer.from(input.base64,"base64");
  const ok=input.mime === "image/jpeg" ? b[0]===255 && b[1]===216 && b[2]===255 : b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (!ok || b.length>2000000) throw new AppError(400,"Use a valid JPEG or PNG under 2 MB");
  return b;
}
const safeSelect={id:true,status:true,documentType:true,reason:true,createdAt:true,expiresAt:true,reviewedAt:true,aiAssessment:true} as const;
export async function purgeExpiredIdentity() {
  await prisma.$transaction(async tx=>{
    const expired=await tx.customerIdentityReview.findMany({where:{status:"PENDING",expiresAt:{lte:new Date()}},select:{id:true,customerProfileId:true}});
    for (const row of expired) {
      const updated=await tx.customerIdentityReview.updateMany({where:{id:row.id,status:"PENDING",expiresAt:{lte:new Date()}},data:{status:"EXPIRED",documentCipher:null,selfieCipher:null,aiAssessment:Prisma.DbNull,reason:"Review expired. Please submit new images."}});
      if(updated.count) await tx.customerProfile.update({where:{id:row.customerProfileId},data:{identityStatus:"EXPIRED"}});
    }
  });
}
export const identityRouter=Router();
identityRouter.use(authenticate,authorize("CUSTOMER"));
identityRouter.get("/",async(req,res,next)=>{try{
  await purgeExpiredIdentity();
  const p=await prisma.customerProfile.findUniqueOrThrow({where:{userId:actor(req)},select:{identityStatus:true,identityReview:{select:safeSelect}}});
  res.set("Cache-Control","no-store").json(p);
}catch(e){next(e);}});
identityRouter.post("/",async(req,res,next)=>{try{
  const d=z.object({documentType:z.enum(["MASKED_AADHAAR","PASSPORT","DRIVING_LICENCE"]),document:image,selfie:image,consent:z.literal(true),masked:z.literal(true),aiConsent:z.boolean().default(false),motionFrame:image.optional()}).parse(req.body);
  const doc=bytes(d.document), selfie=bytes(d.selfie);
  if(doc.equals(selfie)) throw new AppError(400,"Upload a separate recent selfie, not the document image");
  const u=await prisma.user.findUniqueOrThrow({where:{id:actor(req)},include:{customerProfile:true}});
  if(!u.phoneVerifiedAt || !u.customerProfile) throw new AppError(403,"Verify your phone first");
  const p=u.customerProfile;
  await purgeExpiredIdentity();
  if(d.motionFrame && Buffer.from(d.motionFrame.base64,"base64").length>850000) throw new AppError(400,"Camera motion frame is too large");
  if(d.motionFrame && !d.aiConsent) throw new AppError(400,"Consent is required for the optional motion check");
  if(d.motionFrame) bytes(d.motionFrame);
  // Avoid repeated expensive analysis of accounts that already have a pending/approved review.
  const existing=await prisma.customerProfile.findUniqueOrThrow({where:{id:p.id}});
  if(["APPROVED","PENDING"].includes(existing.identityStatus)) throw new AppError(409,"Identity already approved or awaiting review");
  const aiAssessment=d.aiConsent ? await assessIdentity(d.document,d.selfie,d.motionFrame) : {state:"NOT_REQUESTED"};
  const payload={aiAssessment,documentType:d.documentType,documentCipher:seal(doc),selfieCipher:seal(selfie),documentMime:d.document.mime,selfieMime:d.selfie.mime,status:"PENDING",consentAt:new Date(),expiresAt:new Date(Date.now()+7*86400000),reviewedAt:null,reviewedBy:null,reason:null};
  const result=await prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.id}))`;
    const current=await tx.customerProfile.findUniqueOrThrow({where:{id:p.id}});
    if(["APPROVED","PENDING"].includes(current.identityStatus)) throw new AppError(409,"Identity already approved or awaiting review");
    const row=await tx.customerIdentityReview.upsert({where:{customerProfileId:p.id},create:{customerProfileId:p.id,...payload},update:{...payload,id:randomUUID(),createdAt:new Date()},select:safeSelect});
    await tx.customerProfile.update({where:{id:p.id},data:{identityStatus:"PENDING"}});
    return row;
  });
  res.status(201).json(result);
}catch(e){next(e);}});
export const identityAdminRouter=Router();
identityAdminRouter.use(authenticate,authorize("ADMIN"));
identityAdminRouter.get("/",async(_req,res,next)=>{try{
  await purgeExpiredIdentity();
  res.set("Cache-Control","no-store").json(await prisma.customerIdentityReview.findMany({where:{status:"PENDING",expiresAt:{gt:new Date()}},select:{...safeSelect,customerProfile:{select:{user:{select:{name:true,email:true}}}}},orderBy:{createdAt:"asc"},take:100}));
}catch(e){next(e);}});
identityAdminRouter.get("/:id/:kind",async(req,res,next)=>{try{
  const kind=z.enum(["document","selfie"]).parse(req.params.kind);
  const row=await prisma.customerIdentityReview.findFirst({where:{id:String(req.params.id),status:"PENDING",expiresAt:{gt:new Date()}}});
  const cipher=kind==="document"?row?.documentCipher:row?.selfieCipher;
  if(!row || !cipher) throw new AppError(404,"Evidence unavailable");
  const evidence=open(cipher);
  await prisma.auditLog.create({data:{actorId:actor(req),action:kind==="document"?"IDENTITY_DOCUMENT_VIEW":"IDENTITY_SELFIE_VIEW",targetType:"CustomerIdentityReview",targetId:row.id}});
  res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}).type(kind==="document"?row.documentMime:row.selfieMime).send(evidence);
}catch(e){next(e);}});
identityAdminRouter.post("/:id/decision",async(req,res,next)=>{try{
  const d=z.object({status:z.enum(["APPROVED","REJECTED"]),photoMatch:z.boolean().default(false),documentChecked:z.boolean().default(false),reason:z.string().trim().max(500).default("")}).parse(req.body);
  if(d.status==="APPROVED"&&(!d.photoMatch||!d.documentChecked)) throw new AppError(400,"Confirm both photo comparison and document authenticity before approval");
  if(d.status==="REJECTED"&&!d.reason) throw new AppError(400,"Give a reason for resubmission");
  await prisma.$transaction(async tx=>{
    const row=await tx.customerIdentityReview.findUniqueOrThrow({where:{id:String(req.params.id)},include:{customerProfile:true}});
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${row.customerProfileId}))`;
    if(d.status==="APPROVED") {
      const viewed=await tx.auditLog.findMany({where:{actorId:actor(req),targetType:"CustomerIdentityReview",targetId:row.id,action:{in:["IDENTITY_DOCUMENT_VIEW","IDENTITY_SELFIE_VIEW"]}},select:{action:true}});
      if(new Set(viewed.map(v=>v.action)).size!==2) throw new AppError(400,"Open both identity images before approving");
    }
    const changed=await tx.customerIdentityReview.updateMany({where:{id:row.id,status:"PENDING",expiresAt:{gt:new Date()}},data:{status:d.status,reviewedAt:new Date(),reviewedBy:actor(req),reason:d.reason,documentCipher:null,selfieCipher:null,aiAssessment:Prisma.DbNull}});
    if(!changed.count) throw new AppError(409,"Review already decided or expired");
    await tx.customerProfile.update({where:{id:row.customerProfileId},data:{identityStatus:d.status}});
    await tx.notification.create({data:{userId:row.customerProfile.userId,title:"Identity review",body:d.status==="APPROVED"?"Your identity review was approved. You can now book services.":`Please resubmit your identity images: ${d.reason}`}});
  });
  res.json({status:d.status});
}catch(e){next(e);}});
