import { randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { AppError } from "../../common/errors/app-error";
import { TwilioVerify } from "./twilio-verify";

const expiresInSeconds = 300;
const verifyMode = () => env.SMS_MODE === "twilio_verify";
function verifyClient() {
  if (!/^AC[a-f0-9]{32}$/i.test(env.TWILIO_ACCOUNT_SID) || !env.TWILIO_AUTH_TOKEN || !/^VA[a-f0-9]{32}$/i.test(env.TWILIO_VERIFY_SERVICE_SID))
    throw new AppError(503, "Twilio Verify is not configured. Check the Account SID, Auth Token and Verify Service SID.");
  return new TwilioVerify(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, env.TWILIO_VERIFY_SERVICE_SID);
}
export async function sendChallenge(phone: string, purpose: string) {
  if (env.SMS_MODE === "demo" && env.NODE_ENV === "production") throw new AppError(503, "SMS delivery is not configured");
  if (env.SMS_MODE === "webhook" && (!env.SMS_WEBHOOK_URL.startsWith("https://") || !env.SMS_WEBHOOK_TOKEN)) throw new AppError(503, "SMS gateway is not configured");
  if (env.SMS_MODE === "twilio" && (!/^AC[a-f0-9]{32}$/i.test(env.TWILIO_ACCOUNT_SID) || !env.TWILIO_AUTH_TOKEN || !/^MG[a-f0-9]{32}$/i.test(env.TWILIO_MESSAGING_SERVICE_SID) || !env.SMS_OTP_TEMPLATE.includes("{otp}"))) throw new AppError(503,"Twilio SMS is not configured");
  const verify = verifyMode() ? verifyClient() : null;
  const otp = verify ? null : String(randomInt(100000, 1000000));
  // Prefix stored challenges by delivery mode so a known demo OTP cannot
  // be redeemed after switching the server to real SMS.
  const otpHash = verify ? "twilio_verify:pending" : env.SMS_MODE + ":" + await bcrypt.hash(otp!,10);
  const row = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;
    const last = await tx.phoneVerification.findFirst({where:{phone},orderBy:{createdAt:"desc"}});
    if (last && Date.now()-last.createdAt.getTime()<60000) throw new AppError(429,"Wait 60 seconds before requesting another code");
    if (await tx.phoneVerification.count({where:{phone,createdAt:{gte:new Date(Date.now()-3600000)}}}) >= 5) throw new AppError(429,"Too many codes. Try again in an hour");
    // Verify may reuse a pending verification for a recipient. Only the
    // latest local challenge for that recipient may redeem it.
    await tx.phoneVerification.updateMany({where:{phone,...(verify?{}:{purpose}),verifiedAt:null},data:{expiresAt:new Date()}});
    return tx.phoneVerification.create({data:{phone,purpose,otpHash,expiresAt:new Date(Date.now()+expiresInSeconds*1000)}});
  });
  if (env.SMS_MODE !== "demo") {
    try {
      if (verify) {
        const sid = await verify.start(phone);
        const update = await prisma.phoneVerification.updateMany({where:{id:row.id,otpHash:"twilio_verify:pending",verifiedAt:null,expiresAt:{gt:new Date()}},data:{otpHash:"twilio_verify:"+sid}});
        if (!update.count) throw Error("Challenge expired");
      } else {
        const response = env.SMS_MODE === "twilio" ? await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",authorization:"Basic "+Buffer.from(env.TWILIO_ACCOUNT_SID+":"+env.TWILIO_AUTH_TOKEN).toString("base64")},body:new URLSearchParams({To:phone,MessagingServiceSid:env.TWILIO_MESSAGING_SERVICE_SID,Body:env.SMS_OTP_TEMPLATE.replaceAll("{otp}",otp!)}),signal:AbortSignal.timeout(10000)}) : await fetch(env.SMS_WEBHOOK_URL, {method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${env.SMS_WEBHOOK_TOKEN}`},body:JSON.stringify({to:phone,otp,template:"ustaad_registration_otp",expiresInSeconds}),signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw Error("gateway rejected request");
      }
    } catch {
      await prisma.phoneVerification.update({where:{id:row.id},data:{expiresAt:new Date()}});
      throw new AppError(503,verify?"SMS could not be sent. Check Twilio Verify logs, recipient permissions and account balance.":"SMS could not be sent. Please try again later");
    }
  }
  return {challengeId:row.id,expiresInSeconds,resendAfterSeconds:60, ...(env.SMS_MODE === "demo" ? {developmentOtp:otp!}: {})};
}
export async function checkChallenge(id: string, phone: string, purpose: string, otp: string) {
  if (!/^\d{6}$/.test(otp)) throw new AppError(400,"Enter the six-digit code");
  if (env.SMS_MODE==="demo" && env.NODE_ENV==="production") throw new AppError(503,"SMS delivery is not configured");
  const where={id,phone,purpose,verifiedAt:null,expiresAt:{gt:new Date()},attempts:{lt:5}};
  const row=await prisma.phoneVerification.findFirst({where});
  const prefix=env.SMS_MODE+":";
  if (!row || !row.otpHash.startsWith(prefix)) throw new AppError(400,"Code expired, used or unavailable. Request a new code");
  const stored=row.otpHash.slice(prefix.length);
  if (verifyMode()&&!/^VE[a-f0-9]{32}$/i.test(stored)) throw new AppError(400,"Code unavailable. Request a new code");
  const attempt=await prisma.phoneVerification.updateMany({where:{...where,otpHash:row.otpHash},data:{attempts:{increment:1}}});
  if (!attempt.count) throw new AppError(400,"Code expired or already used");
  let approved:boolean;
  if (verifyMode()) {
    try { approved=await verifyClient().check(stored,phone,otp); }
    catch { throw new AppError(503,"Verification service unavailable. Try again or request a new code"); }
  } else approved=await bcrypt.compare(otp,stored);
  if (!approved) throw new AppError(400,"Incorrect or expired code. Try again or request a new one");
  return row.id;
}
export async function consumeChallenge(tx: Prisma.TransactionClient,id: string) {
  const used=await tx.phoneVerification.updateMany({where:{id,verifiedAt:null,expiresAt:{gt:new Date()},attempts:{lte:5}},data:{verifiedAt:new Date()}});
  if (!used.count) throw new AppError(400,"Code expired or already used");
}
