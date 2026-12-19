import { z } from "zod";
import { env } from "../../config/env";
import { Prisma } from "@prisma/client";

type Image = { mime: "image/jpeg" | "image/png"; base64: string };
const assessment = z.object({
  state: z.enum(["ANALYZED", "UNAVAILABLE"]),
  face: z.enum(["SIMILAR", "LOW_SIMILARITY", "UNCERTAIN", "NO_SINGLE_FACE", "POOR_QUALITY", "UNAVAILABLE"]).optional(),
  similarity: z.number().min(-1).max(1).nullable().optional(),
  documentFaces: z.number().int().min(0).max(50).optional(),
  selfieFaces: z.number().int().min(0).max(50).optional(),
  ocr: z.enum(["TEXT_DETECTED", "TEXT_UNCLEAR", "UNAVAILABLE"]).optional(),
  motion: z.enum(["MOVEMENT_OBSERVED", "MOVEMENT_UNCLEAR", "NOT_REQUESTED", "UNAVAILABLE"]).optional(),
  model: z.literal("YuNet/SFace + Tesseract").optional(),
});
export async function assessIdentity(document: Image, selfie: Image, motionFrame?: Image): Promise<Prisma.InputJsonObject> {
  // Local prototype only. Do not send actual identity data to the demo model.
  if (env.NODE_ENV === "production" || !env.IDENTITY_AI_TOKEN) return { state: "UNAVAILABLE" };
  try {
    const res = await fetch(env.AI_SERVICE_URL + "/identity/analyze", {
      method: "POST",
      headers: { "content-type": "application/json", "x-identity-token": env.IDENTITY_AI_TOKEN },
      body: JSON.stringify({ document: document.base64, selfie: selfie.base64, motionFrame: motionFrame?.base64 }),
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) return { state: "UNAVAILABLE" };
    // Only allow a bounded, predefined summary; never persist OCR text, photos or embeddings here.
    const parsed = assessment.parse(await res.json());
    return JSON.parse(JSON.stringify(parsed)) as Prisma.InputJsonObject;
  } catch {
    return { state: "UNAVAILABLE" };
  }
}
