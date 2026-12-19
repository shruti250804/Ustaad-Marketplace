import { createHmac, timingSafeEqual } from "node:crypto";
export function signatureMatches(secret: string, data: string | Buffer, signature: string) {
  if (!secret || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(data).digest(), Buffer.from(signature, "hex"));
}
export function amountInPaise(amount: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) throw Error("Invalid amount");
  const [whole, fraction = ""] = amount.split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(paise) || paise < 1 || paise > 100000000) throw Error("Amount outside supported online payment range");
  return paise;
}
export function gatewayPaymentMatches(p: any, order: string, amount: number) {
  return !!p && typeof p.id === "string" && p.order_id === order && p.amount === amount && p.currency === "INR" && (p.status === "captured" || p.status === "refunded") && Number.isInteger(p.amount_refunded) && p.amount_refunded >= 0 && p.amount_refunded <= amount;
}
