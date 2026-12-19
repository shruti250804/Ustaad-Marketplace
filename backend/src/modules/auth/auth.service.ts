import { prisma } from "../../config/database";
import { checkChallenge, consumeChallenge, sendChallenge } from "./phone-otp";
import bcrypt from "bcryptjs";
import { AccountStatus, type UserRole } from "@prisma/client";
import { AppError } from "../../common/errors/app-error";
import {
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from "../../common/security/tokens";
import { env } from "../../config/env";
import { authRepository } from "./auth.repository";
import { refreshProviderApproval } from "../providers/provider.onboarding";
const publicUser = (user: {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  status: AccountStatus;
  phoneVerifiedAt: Date | null;
}) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  status: user.status,
  phoneVerifiedAt: user.phoneVerifiedAt,
});
async function issue(user: { id: string; email: string; role: UserRole }) {
  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  await authRepository.storeRefresh(
    user.id,
    hashToken(refreshToken),
    new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 86400000),
  );
  return { accessToken, refreshToken };
}
export const authService = {
  async register(input: {name:string;email:string;phone:string;password:string;challengeId:string;otp:string}, role: UserRole) {
    const id = await checkChallenge(input.challengeId,input.phone,`REGISTER_${role}`,input.otp);
    const passwordHash = await bcrypt.hash(input.password,12);
    const user = await prisma.$transaction(async tx => {
      await consumeChallenge(tx,id);
      return tx.user.create({data:{name:input.name.trim(),email:input.email.toLowerCase(),phone:input.phone,passwordHash,role,phoneVerifiedAt:new Date(),status:role === "PROVIDER" ? AccountStatus.PROFILE_INCOMPLETE : AccountStatus.ACTIVE,
        ...(role === "CUSTOMER" ? {customerProfile:{create:{}}} : {providerProfile:{create:{badges:{create:{type:"MOBILE_VERIFIED"}}}}})}});
    });
    return {user:publicUser(user),tokens:await issue(user)};
  },
  async login(email: string, password: string) {
    const user = await authRepository.findByEmail(email.toLowerCase());
    if (!user || !(await bcrypt.compare(password, user.passwordHash)))
      throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
    if (
      [AccountStatus.SUSPENDED, AccountStatus.DELETED].includes(
        user.status as any,
      ) ||
      user.deletedAt
    )
      throw new AppError(403, "Account unavailable", "ACCOUNT_BLOCKED");
    return { user: publicUser(user), tokens: await issue(user) };
  },
  async refresh(token: string) {
    let payload: ReturnType<typeof verifyRefreshToken>;
    try {
      payload = verifyRefreshToken(token);
    } catch {
      throw new AppError(401, "Invalid refresh token");
    }
    const current = await authRepository.findRefresh(hashToken(token));
    if (!current || current.revokedAt || current.expiresAt < new Date())
      throw new AppError(
        401,
        "Refresh token is no longer valid",
        "INVALID_REFRESH_TOKEN",
      );
    const account = await prisma.user.findUnique({ where: { id: payload.id } });
    if (
      !account ||
      account.deletedAt ||
      ["SUSPENDED", "DELETED"].includes(account.status)
    )
      throw new AppError(403, "Account unavailable");
    const identity = {
      id: account.id,
      email: account.email,
      role: account.role,
    };
    const replacement = signRefreshToken(identity);
    const replacementHash = hashToken(replacement);
    await prisma.$transaction(async (tx) => {
      const rotated = await tx.refreshToken.updateMany({
        where: { id: current.id, revokedAt: null },
        data: { revokedAt: new Date(), replacedBy: replacementHash },
      });
      if (!rotated.count) throw new AppError(401, "Refresh token already used");
      await tx.refreshToken.create({
        data: {
          userId: payload.id,
          tokenHash: replacementHash,
          expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 86400000),
        },
      });
    });
    return {
      accessToken: signAccessToken(identity),
      refreshToken: replacement,
    };
  },
  logout: (token: string) => authRepository.revokeRefresh(hashToken(token)),
  async sendOtp(phone:string, userId:string) {
    const user = await prisma.user.findUniqueOrThrow({where:{id:userId}});
    if (user.phone !== phone) throw new AppError(403,"Use your own registered phone");
    return sendChallenge(phone,`ACCOUNT_${userId}`);
  },
  async verifyOtp(phone:string, otp:string, challengeId:string, userId:string) {
    const user = await prisma.user.findUniqueOrThrow({where:{id:userId}});
    if (user.phone !== phone) throw new AppError(403,"Use your own registered phone");
    const id = await checkChallenge(challengeId,phone,`ACCOUNT_${userId}`,otp);
    await prisma.$transaction(async tx => {
      await consumeChallenge(tx,id);
      const u = await tx.user.update({where:{id:userId},data:{phoneVerifiedAt:new Date()},include:{providerProfile:true}});
      if (u.providerProfile) {
        await tx.providerBadge.upsert({where:{providerId_type:{providerId:u.providerProfile.id,type:"MOBILE_VERIFIED"}},create:{providerId:u.providerProfile.id,type:"MOBILE_VERIFIED"},update:{}});
        await refreshProviderApproval(userId,tx);
      }
    });
    return {verified:true};
  },
};
