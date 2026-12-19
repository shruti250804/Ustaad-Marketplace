import { passwordRouter } from "./password.routes";
import { Router } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { sendChallenge } from "./phone-otp";
const phone = z.string().regex(/^\+[1-9]\d{9,14}$/).refine(v=>!/(\d)\1{6,}/.test(v),"Invalid phone number");
const otpLimit = rateLimit({windowMs:60000,limit:15,standardHeaders:true,legacyHeaders:false});
import { authenticate } from "../../common/middleware/authenticate";
import { validate } from "../../common/middleware/validate";
import { authController as c } from "./auth.controller";
import {
  loginSchema,
  otpSchema,
  refreshSchema,
  registerSchema,
} from "./auth.schema";
const safe = (fn: Function) => (req: any, res: any, next: any) =>
  Promise.resolve(fn(req, res, next)).catch(next);
export const authRouter = Router();
authRouter.post("/registration-otp", otpLimit, safe(async (req:any,res:any) => {
  const d = z.object({phone,role:z.enum(["CUSTOMER","PROVIDER"])}).parse(req.body);
  res.json(await sendChallenge(d.phone,`REGISTER_${d.role}`));
}));
authRouter.post(
  "/register/customer", otpLimit,
  validate(registerSchema),
  safe(c.registerCustomer),
);
authRouter.post(
  "/register/provider", otpLimit,
  validate(registerSchema),
  safe(c.registerProvider),
);
authRouter.post("/login", validate(loginSchema), safe(c.login));
authRouter.post("/refresh", validate(refreshSchema), safe(c.refresh));
authRouter.post("/logout", validate(refreshSchema), safe(c.logout));
authRouter.get("/me", authenticate, c.me);
authRouter.post("/send-phone-otp", authenticate, otpLimit, validate(otpSchema), safe(c.sendOtp));
authRouter.post("/verify-phone-otp", authenticate, otpLimit, safe(async (req:any,res:any) => {
  z.object({phone,otp:z.string().regex(/^\d{6}$/),challengeId:z.uuid()}).parse(req.body);
  await c.verifyOtp(req,res);
}));

authRouter.use(passwordRouter);
