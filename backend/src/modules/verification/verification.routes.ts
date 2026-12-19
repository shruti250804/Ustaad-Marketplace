import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { prisma } from "../../config/database";
import { authenticate } from "../../common/middleware/authenticate";
import { authorize } from "../../common/middleware/authorize";
import type { AuthenticatedRequest } from "../../common/types/authenticated-request";
import { AppError } from "../../common/errors/app-error";
export const verificationRouter = Router();
verificationRouter.use(authenticate, authorize("PROVIDER"));
// The legacy simulated identity flow is retired. Use /account/provider-identity.
verificationRouter.post(["/digilocker/start","/digilocker/callback"], (_req,res)=>{res.status(410).json({message:"Use the mandatory photo ID and selfie review instead"});});
verificationRouter.post("/skill", async (req, res, next) => {
  try {
    const d = z
        .object({
          documentType: z.enum(["ITI","APPRENTICESHIP","SKILL_INDIA","TRADE_LICENCE","DIPLOMA","OTHER"]),
          mimeType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
          contentBase64: z.string().min(4).max(7000000),
        })
        .parse(req.body),
      p = await prisma.providerProfile.findUniqueOrThrow({
        where: { userId: (req as AuthenticatedRequest).user!.id },
      });
    const bytes = Buffer.from(d.contentBase64, "base64");
    if (bytes.length > 5000000 || !bytes.length)
      throw new AppError(400, "Upload must be between 1 byte and 5 MB");
    const valid =
      d.mimeType === "application/pdf"
        ? bytes.subarray(0, 5).toString() === "%PDF-"
        : d.mimeType === "image/png"
          ? bytes
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : bytes[0] === 255 && bytes[1] === 216;
    if (!valid) throw new AppError(400, "File content does not match its type");
    const storageKey = randomUUID();
    await mkdir("private-uploads", { recursive: true, mode: 0o700 });
    await writeFile(`private-uploads/${storageKey}`, bytes, { mode: 0o600 });
    res.status(201).json(
      await prisma.verificationRequest.create({
        data: {
          providerId: p.id,
          verificationType: "SKILL",
          documentType: d.documentType,
          source: "USER_UPLOAD",
          evidence: {
            create: {
              storageKey,
              mimeType: d.mimeType,
              sizeBytes: bytes.length,
              expiresAt: new Date(Date.now() + 7 * 86400000),
            },
          },
        },
      }),
    );
  } catch (e) {
    next(e);
  }
});
