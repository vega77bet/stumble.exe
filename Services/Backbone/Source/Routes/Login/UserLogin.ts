import {randomBytes} from "node:crypto";
import { Router } from "express";
import j from "joi";
import { ValidateBody, ValidateHeaders } from "../../Modules/Middleware";
import { LPUser } from "../../Models/LPUser";
import { BackboneUser } from "../../Models/BackboneUser";
import { msg } from "../../Modules/Logger";
import { JWT_SECRET } from "../../Backbone/Config";
import { MongoServerError } from "mongodb";
import { backendIdentity,credentialDigest,matchesCredential,issueTokens,localEnrollmentEnabled,ensureProfile,backendAccountConflict,nativeAccountBanned,resolveSession,ACCESS_MS } from "../../Modules/Sessions";

const App = Router();

// Compatibility endpoint used by the 0.64 Raid client. Older builds call
// /user/login directly and expect the legacy profile payload rather than the
// Backbone token response returned by /api/v1/userLoginExternal.
async function loginIdentity(userId:string,deviceId:string,nickname:string,clientToken:string,deviceName:string,devicePlatform:number,create:boolean){
 const trusted=await backendIdentity(clientToken);
 if(trusted&&trusted.device!==deviceId)return {status:409};
 // Development clients retain a logical tournament identity while the
 // Backend bearer belongs to its server account id. Bind the profile to that
 // bearer only after the trusted device check; production never accepts it.
 if(trusted&&trusted.id!==userId){
  if(process.env.ENVIRONMENT!=="develop"||process.env.BACKBONE_PHOTON_ACCOUNT_BRIDGE!=="true")return {status:409};
  const existing=await LPUser.findOne({UserId:userId});
  if(existing&&existing.DeviceIdentifier!==deviceId)return {status:409};
  const data={AccessToken:clientToken,ExpireAt:new Date(Date.now()+ACCESS_MS),Provider:"native" as const,Nickname:existing?.Nickname||nickname,DeviceIdentifier:deviceId,LastSeenAt:new Date()};
  if(existing) await LPUser.updateOne({_id:existing._id},{$set:data});
  else await LPUser.create({UserId:userId,DeviceIdentifier:deviceId,Nickname:nickname,DeviceName:deviceName,DevicePlatform:devicePlatform,ClientToken:credentialDigest(clientToken),...data});
  await ensureProfile(userId,data.Nickname);
  return {status:200,tokens:{AccessToken:clientToken,RefreshToken:"",ExpireAt:data.ExpireAt},nickname:data.Nickname};
 }
 if(trusted){
  const account=await resolveSession(clientToken);
  if(!account)return {status:409};
  // The Backend owns this token; do not exchange it for independent native credentials.
  return {status:200,tokens:{AccessToken:clientToken,RefreshToken:"",ExpireAt:undefined},nickname:trusted.nickname};
 }
 const [byId,byDevice]=await Promise.all([LPUser.findOne({UserId:userId}),LPUser.findOne({DeviceIdentifier:deviceId})]);
 if(byId&&byId.DeviceIdentifier!==deviceId||byDevice&&byDevice.UserId!==userId)return {status:409};
 const existing=byId||byDevice;
 // Explicit standalone enrollment is for isolated development, not normal Backend clients.
 const strong=/^[a-f0-9]{64}$/i.test(clientToken);
 const known=!!existing&&strong&&matchesCredential(existing.ClientToken,clientToken);
 const enroll=!existing&&localEnrollmentEnabled()&&strong&&!await backendAccountConflict(userId,deviceId);
 if(!trusted&&!known&&!enroll)return {status:401};
 if(await nativeAccountBanned(userId))return {status:403};
 if(!existing&&!create)return {status:401};
 if(existing?.Provider==="backend"&&!trusted)return {status:401};
 const tokens=issueTokens(userId),nick=trusted?.nickname||(existing&&nickname==="Player"?existing.Nickname:nickname);
 const data={Nickname:nick,DeviceName:deviceName,DevicePlatform:devicePlatform,Provider:"native" as const,...tokens,LastSeenAt:new Date()};
 try{
  if(existing){
   const update=await LPUser.updateOne({_id:existing._id,AccessToken:existing.AccessToken},{$set:data});
   if(update.modifiedCount!==1)return {status:409};
  }else await LPUser.create({...data,UserId:userId,DeviceIdentifier:deviceId,ClientToken:credentialDigest(clientToken)});
 }catch(e:any){if(e?.code===11000)return {status:409};throw e;}
 await ensureProfile(userId,nick);
 return {status:200,tokens,nickname:nick};
}
App.post("/user/login",async(req,res)=>{
 const b=req.body??{},id=String(b.userId??b.Id??b.id??""),device=String(b.deviceId??b.DeviceId??b.deviceIdentifier??""),client=String(b.clientToken??"");
 if(!/^\d{1,15}$/.test(id)||Number(id)<=0||!device||device.length>256)return res.status(400).json({message:"Identity required"});
 const r=await loginIdentity(id,device,String(b.username??b.nickName??b.nickname??"Player"),client,String(b.deviceName??"Stumble"),Number(b.devicePlatform??0),true);
 if(r.status!==200||!r.tokens)return res.status(r.status).json({message:"Login rejected"});
 const t=r.tokens,profile={id:Number(id),userId:Number(id),username:r.nickname,stumbleId:r.nickname,country:"BR",trophys:0,crowns:0,experience:0,gems:0,coins:0};
 return res.json({...profile,success:true,status:1,banned:false,token:t.AccessToken,accessToken:t.AccessToken,access_token:t.AccessToken,refreshToken:t.RefreshToken,refresh_token:t.RefreshToken,AccessToken:t.AccessToken,Token:t.AccessToken,UserId:Number(id),DeviceId:device,Version:String(b.Version??"0.64"),ClientToken:t.AccessToken,User:profile,user:profile,data:profile});
});

const LoginSchema = j
  .object({
    backbone_app_id: j.string().required().valid("8561191D-03B7-423E-B779-D2F6E77A3A45"),
    "x-unity-version": j.string().required(),
  })
  .unknown(true);

const LoginBodySchema = j
  .object({
    createNewUser: j.number().required(),
    userId: j.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).required(),
    deviceId: j.string().max(256).required(),
    deviceName: j.string().required(),
    devicePlatform: j.number().required(),
    nickName: j.string().max(64).required(),
    clientToken: j.string().required(),
  })
  .unknown(true);

App.post("/userLoginExternal",ValidateHeaders(LoginSchema),ValidateBody(LoginBodySchema),async(req,res)=>{
 const b=req.body,r=await loginIdentity(String(b.userId),b.deviceId,b.nickName,b.clientToken,b.deviceName,b.devicePlatform,Boolean(b.createNewUser));
 if(r.status!==200||!r.tokens)return res.status(r.status).json({message:"Login rejected"});
 let photonJwt="";
 try {
  const base=String(process.env.BACKEND_URL||"").replace(/\/$/,"");
  if(base){
   const photon=await fetch(base+"/photon/token",{headers:{Authorization:"Bearer "+b.clientToken}});
   if(photon.ok){const body=await photon.json() as any;if(typeof body.PhotonJwt==="string")photonJwt=body.PhotonJwt;}
   if(!photonJwt && process.env.ENVIRONMENT==="develop" && process.env.BACKBONE_PHOTON_ACCOUNT_BRIDGE==="true"){
    const legacy=await fetch(base+"/user/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({DeviceId:b.deviceId,StumbleId:"VEGA-"+String(b.userId),Version:req.get("x-unity-version")||"0.71"})});
    if(legacy.ok){const body=await legacy.json() as any;if(typeof body.PhotonJwt==="string")photonJwt=body.PhotonJwt;}
   }
  }
 } catch { /* Photon remains unavailable until its authorized service is configured. */ }
 return res.json({accessToken:r.tokens.AccessToken,refreshToken:r.tokens.RefreshToken,expireAt:r.tokens.ExpireAt,PhotonJwt:photonJwt});
});

export default {
  App,
  DefaultAPI: "/api/v1",
};
