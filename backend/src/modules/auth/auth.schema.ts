import { z } from "zod";
const blockedDomains = new Set(["test.com", "example.com", "example.org", "mailinator.com", "tempmail.com", "10minutemail.com"]);
const credentials = z.object({
  name: z.string().min(2).max(80),
  email: z.email().refine((value) => !blockedDomains.has(value.toLowerCase().split("@")[1] ?? ""), "Use a real, non-disposable email address"),
  phone: z.string().regex(/^\+[1-9]\d{9,14}$/, "Use a real phone number with country code").refine((v) => !/(\d)\1{6,}/.test(v), "Invalid phone number"),
  password: z.string().min(8).max(72),
  challengeId: z.uuid(),
  otp: z.string().regex(/^\d{6}$/),
});
export const registerSchema = z.object({
  body: credentials,
  query: z.any(),
  params: z.any(),
});
export const loginSchema = z.object({
  body: z.object({ email: z.email(), password: z.string().min(1) }),
  query: z.any(),
  params: z.any(),
});
export const refreshSchema = z.object({
  body: z.object({ refreshToken: z.string().min(20) }),
  query: z.any(),
  params: z.any(),
});
export const otpSchema = z.object({
  body: z.object({
    phone: z.string().min(8),
    otp: z.string().length(6).optional(),
  }),
  query: z.any(),
  params: z.any(),
});
