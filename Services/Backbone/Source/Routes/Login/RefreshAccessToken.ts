import { Router } from "express";
import j from "joi";
import { ValidateBody, ValidateHeaders } from "../../Modules/Middleware";
import { LPUser } from "../../Models/LPUser";
import { BackboneUser } from "../../Models/BackboneUser";
import { JWT_SECRET } from "../../Backbone/Config";
import { issueTokens,validRefresh,ensureProfile,nativeAccountBanned } from "../../Modules/Sessions";

const App = Router();

const RefreshSchema = j
  .object({
    backbone_app_id: j.string().required().valid("8561191D-03B7-423E-B779-D2F6E77A3A45"),
    "x-unity-version": j.string().required(),
  })
  .unknown(true);

const RefreshBodySchema = j
  .object({
    accessToken: j.string().required(),
    refreshToken: j.string().required(),
    deviceId: j.string().required(),
  })
  .unknown(true);

App.post("/refreshAccessToken", ValidateHeaders(RefreshSchema), ValidateBody(RefreshBodySchema), async (req, res) => {
  const {deviceId,accessToken,refreshToken}=req.body;
  const filter={DeviceIdentifier:deviceId,AccessToken:accessToken,RefreshToken:refreshToken,Provider:{$ne:"backend"}};
  const account=await LPUser.findOne(filter);
  if(!account||!validRefresh(refreshToken,account.UserId)||account.RefreshExpireAt&&+account.RefreshExpireAt<=Date.now())return res.status(401).json({});
  if(await nativeAccountBanned(account.UserId))return res.status(403).json({});
  const tokens=issueTokens(account.UserId);
  const updated=await LPUser.updateOne({...filter,_id:account._id},{$set:{...tokens,LastSeenAt:new Date(),Provider:"native"}});
  if(updated.modifiedCount!==1)return res.status(401).json({});
  await ensureProfile(account.UserId,account.Nickname);
  return res.status(200).json({accessToken:tokens.AccessToken,refreshToken:tokens.RefreshToken,expireAt:tokens.ExpireAt});

});

export default {
  App,
  DefaultAPI: "/api/v1",
};
