import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { AppError } from "../../common/errors/app-error";
import { authenticate } from "../../common/middleware/authenticate";
import { authorize } from "../../common/middleware/authorize";
import type { AuthenticatedRequest } from "../../common/types/authenticated-request";
import { signatureMatches, amountInPaise, gatewayPaymentMatches } from "./payment-core";
const actor = (r: any) => (r as AuthenticatedRequest).user!;
const idSchema = z.string().uuid();
const paymentId = z.string().regex(/^pay_[A-Za-z0-9]+$/).max(100);
const payable = ["COMPLETED", "REVIEWED"];
function mode() {
  if (env.PAYMENT_MODE === "demo" && env.NODE_ENV !== "production") return "DEMO";
  if (env.PAYMENT_MODE === "razorpay" && /^rzp_(test|live)_/.test(env.RAZORPAY_KEY_ID) && env.RAZORPAY_KEY_SECRET) {
    if (env.NODE_ENV === "production" && (!env.RAZORPAY_KEY_ID.startsWith("rzp_live_") || !env.RAZORPAY_WEBHOOK_SECRET)) return "DISABLED";
    return env.RAZORPAY_KEY_ID.startsWith("rzp_test_") ? "RAZORPAY_TEST" : "RAZORPAY_LIVE";
  }
  return "DISABLED";
}
async function gateway(path: string, data?: object) {
  if (!mode().startsWith("RAZORPAY")) throw new AppError(503,"Online payment is not configured");
  const r=await fetch(`https://api.razorpay.com/v1${path}`,{
    method:data?"POST":"GET",headers:{Authorization:"Basic "+Buffer.from(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET).toString("base64"),"Content-Type":"application/json"},...(data?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(10000)
  }).catch(()=>{throw new AppError(503,"Payment gateway unavailable; retry later");});
  if(!r.ok) throw new AppError(502,"Payment gateway request failed; retry later");
  return r.json() as Promise<any>;
}
async function owned(id:string,u:ReturnType<typeof actor>) {
  const b=await prisma.booking.findFirst({where:{id,...(u.role==="CUSTOMER"?{customer:{userId:u.id}}:u.role==="PROVIDER"?{provider:{userId:u.id}}:{})},include:{payment:true,customer:{select:{userId:true}},provider:{select:{userId:true}}}});
  if(!b) throw new AppError(404,"Booking not found"); return b;
}
async function recordCaptured(order:string,p:any) {
  return prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${order}))`;
    const row=await tx.bookingPayment.findUnique({where:{gatewayOrderId:order},include:{booking:{select:{customer:{select:{userId:true}},provider:{select:{userId:true}}}}}});
    if(!row || row.mode!==mode() || !gatewayPaymentMatches(p,order,row.amountPaise)) throw new AppError(409,"Payment not captured or does not match this order");
    if(row.gatewayPaymentId && row.gatewayPaymentId!==p.id) throw new AppError(409,"Order has a different recorded payment");
    const refunded=Math.max(row.refundedPaise,p.amount_refunded);
    const status=refunded===row.amountPaise?"REFUNDED":refunded>0?"PARTIALLY_REFUNDED":"PAID";
    if(row.status===status && row.gatewayPaymentId===p.id && row.refundedPaise===refunded) return row;
    const saved=await tx.bookingPayment.update({where:{id:row.id},data:{status,gatewayPaymentId:p.id,refundedPaise:refunded,paidAt:row.paidAt||new Date()}});
    await tx.notification.createMany({data:[row.booking.customer.userId,row.booking.provider.userId].map(userId=>({userId,title:"Payment update",body:`${status.replaceAll("_"," ")} · booking ${row.bookingId.slice(0,8)}${row.mode==="RAZORPAY_TEST"?" (test)":""}`}))});
    return saved;
  });
}
export const paymentRouter=Router();
paymentRouter.use(authenticate);
paymentRouter.get("/",async(req,res,next)=>{try{
  const u=actor(req);res.json(await prisma.bookingPayment.findMany({where:{booking:u.role==="CUSTOMER"?{customer:{userId:u.id}}:u.role==="PROVIDER"?{provider:{userId:u.id}}:{}},include:{booking:{select:{id:true,status:true,service:{select:{name:true}},preferredAt:true}}},orderBy:{createdAt:"desc"},take:100}));
}catch(e){next(e);}});
paymentRouter.get("/:id",async(req,res,next)=>{try{
  const b=await owned(idSchema.parse(req.params.id),actor(req));res.json({payment:b.payment,mode:mode(),payable:payable.includes(b.status)&&Number(b.finalAmount)>0});
}catch(e){next(e);}});
paymentRouter.post("/:id/order",authorize("CUSTOMER"),async(req,res,next)=>{try{
  const id=idSchema.parse(req.params.id),u=actor(req),m=mode();
  if(m==="DISABLED") throw new AppError(503,"Online payments are disabled; configure the gateway");
  await owned(id,u);
  const row=await prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    const b=await tx.booking.findUniqueOrThrow({where:{id},include:{payment:true,customer:true}});
    if(b.customer.userId!==u.id || !payable.includes(b.status)||!b.finalAmount) throw new AppError(409,"Payment is available only after completed work");
    let amount:number;try{amount=amountInPaise(b.finalAmount.toString());}catch{throw new AppError(400,"Final amount is outside the supported payment range");}
    if(b.payment){if(b.payment.mode!==m || b.payment.amountPaise!==amount) throw new AppError(409,"Existing payment uses another configuration; contact support");return b.payment;}
    let order:string;
    if(m==="DEMO")order="demo_"+randomUUID();
    else {const created=await gateway("/orders",{amount,currency:"INR",receipt:"u_"+id,notes:{bookingId:id}});if(typeof created.id!=="string"||created.amount!==amount||created.currency!=="INR")throw new AppError(502,"Invalid gateway order");order=created.id;}
    return tx.bookingPayment.create({data:{bookingId:id,amountPaise:amount,mode:m,gatewayOrderId:order}});
  },{timeout:20000,maxWait:10000});
  res.json({payment:row,keyId:m.startsWith("RAZORPAY")?env.RAZORPAY_KEY_ID:null});
}catch(e){next(e);}});
paymentRouter.post("/:id/demo-complete",authorize("CUSTOMER"),async(req,res,next)=>{try{
  if(mode()!=="DEMO")throw new AppError(403,"Demo payments are unavailable");
  const b=await owned(idSchema.parse(req.params.id),actor(req));
  if(!payable.includes(b.status)||b.payment?.mode!=="DEMO")throw new AppError(409,"No payable demo order");
  const row=await prisma.$transaction(async tx=>{
    const result=await tx.bookingPayment.updateMany({where:{id:b.payment!.id,mode:"DEMO",status:"PENDING",booking:{status:{in:["COMPLETED","REVIEWED"]}}},data:{status:"PAID",paidAt:new Date(),gatewayPaymentId:"demo_"+randomUUID()}});
    if(result.count)await tx.notification.createMany({data:[b.customer.userId,b.provider.userId].map(userId=>({userId,title:"Demo payment",body:"Simulation completed. No money was transferred."}))});
    return tx.bookingPayment.findUniqueOrThrow({where:{id:b.payment!.id}});
  });res.json(row);
}catch(e){next(e);}});
paymentRouter.post("/:id/verify",authorize("CUSTOMER"),async(req,res,next)=>{try{
  const b=await owned(idSchema.parse(req.params.id),actor(req)),d=z.object({razorpay_payment_id:paymentId,razorpay_order_id:z.string().max(100),razorpay_signature:z.string().length(64)}).parse(req.body),p=b.payment;
  if(!p?.gatewayOrderId||p.mode!==mode()||!p.mode.startsWith("RAZORPAY")||p.gatewayOrderId!==d.razorpay_order_id||!signatureMatches(env.RAZORPAY_KEY_SECRET,p.gatewayOrderId+"|"+d.razorpay_payment_id,d.razorpay_signature))throw new AppError(400,"Invalid payment verification");
  const actual=await gateway("/payments/"+d.razorpay_payment_id);res.json(await recordCaptured(p.gatewayOrderId,actual));
}catch(e){next(e);}});
paymentRouter.post("/:id/reconcile",async(req,res,next)=>{try{
  const b=await owned(idSchema.parse(req.params.id),actor(req)),p=b.payment;
  if(!p?.gatewayOrderId||!p.mode.startsWith("RAZORPAY")||p.mode!==mode())throw new AppError(409,"No gateway order to reconcile");
  const data=await gateway("/orders/"+encodeURIComponent(p.gatewayOrderId)+"/payments");
  const actual=(data.items||[]).find((x:any)=>gatewayPaymentMatches(x,p.gatewayOrderId!,p.amountPaise)&&(!p.gatewayPaymentId||x.id===p.gatewayPaymentId));
  res.json(actual?await recordCaptured(p.gatewayOrderId,actual):p);
}catch(e){next(e);}});
// Mounted with express.raw BEFORE JSON middleware. No login: signature authenticates gateway.
export const paymentWebhook=Router();
paymentWebhook.post("/",async(req,res,next)=>{try{
  if(!mode().startsWith("RAZORPAY")||!Buffer.isBuffer(req.body)||!signatureMatches(env.RAZORPAY_WEBHOOK_SECRET,req.body,req.header("x-razorpay-signature")||""))throw new AppError(400,"Invalid webhook signature");
  const event=JSON.parse(req.body.toString("utf8"));
  if(!["payment.captured","order.paid","refund.processed"].includes(event.event))return res.sendStatus(200);
  const candidate=event.payload?.payment?.entity?.id||event.payload?.refund?.entity?.payment_id;
  const pid=paymentId.safeParse(candidate);if(!pid.success)return res.sendStatus(200);
  const actual=await gateway("/payments/"+pid.data);
  const row=await prisma.bookingPayment.findUnique({where:{gatewayOrderId:actual.order_id||""}});
  if(row&&row.mode===mode())await recordCaptured(actual.order_id,actual);
  res.sendStatus(200);
}catch(e){next(e);}});
