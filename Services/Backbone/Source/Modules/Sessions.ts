import mongoose from "mongoose";
import { randomBytes,randomUUID,timingSafeEqual,createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../Backbone/Config";
import { LPUser } from "../Models/LPUser";
import { BackboneUser } from "../Models/BackboneUser";
export const ACCESS_MS=7*24*60*60*1000, REFRESH_MS=14*24*60*60*1000;
export function equalSecret(a:unknown,b:unknown):boolean {
 if(typeof a!=="string"||typeof b!=="string"||!a||!b)return false;
 const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);
}
export function credentialDigest(secret:string):string{return "sha256:"+createHash("sha256").update(secret,"utf8").digest("hex");}
export function matchesCredential(stored:string,secret:string):boolean{
 return /^sha256:[a-f0-9]{64}$/.test(stored||"")&&equalSecret(stored,credentialDigest(secret));
}
export function issueTokens(id:string){const now=Date.now(),expires=new Date(now+ACCESS_MS),refreshExpires=new Date(now+REFRESH_MS);
 const access=jwt.sign({userid:id,kind:"access",jti:randomUUID()},JWT_SECRET,{algorithm:"HS256",expiresIn:ACCESS_MS/1000});
 const refresh=jwt.sign({userid:id,kind:"refresh",jti:randomUUID()},JWT_SECRET,{algorithm:"HS256",expiresIn:REFRESH_MS/1000});
 return {AccessToken:access,RefreshToken:refresh,ExpireAt:expires,RefreshExpireAt:refreshExpires};
}
export function validRefresh(token:string,id:string):boolean{try{
 const p=jwt.verify(token,JWT_SECRET,{algorithms:["HS256"]});
 return typeof p==="object"&&String(p.userid)===id&&(p.kind==="refresh"||p.kind===undefined);
}catch{return false}}
export async function ensureProfile(id:string,nickname:string){
 await BackboneUser.updateOne({UserId:id},{$setOnInsert:{UserId:id,Username:nickname,TournamentsWon:0,Tournaments:{}}},{upsert:true});
}
export async function backendIdentity(token:unknown){
 if(typeof token!=="string"||token.length<16||token.length>4096)return null;
 const dbName=process.env.BACKBONE_BACKEND_DB_NAME||"stumblewave_backend_dev";
 if(!/^[A-Za-z0-9_-]{1,63}$/.test(dbName))throw Error("Invalid backend database name");
 const db=mongoose.connection.useDb(dbName,{useCache:true}).db;
 if(!db)return null;
 const rows=await db.collection("Users").find({token},{projection:{id:1,deviceId:1,username:1,isBanned:1,tokenExpiresAt:1}}).limit(2).toArray();
 if(rows.length!==1)return null;
 const u=rows[0];if(u.isBanned===true||!Number.isSafeInteger(u.id)||u.id<=0||typeof u.deviceId!=="string"||!u.deviceId||u.tokenExpiresAt&&+new Date(u.tokenExpiresAt)<=Date.now())return null;
 const duplicates=await db.collection("Users").countDocuments({$or:[{id:u.id},{deviceId:u.deviceId}]},{limit:2});
 if(duplicates!==1)return null;
 return {id:String(u.id),device:u.deviceId,nickname:typeof u.username==="string"&&u.username?u.username:"Player"+u.id};
}
export async function backendAccountConflict(id:string,device:string){
 const db=mongoose.connection.useDb(process.env.BACKBONE_BACKEND_DB_NAME||"stumblewave_backend_dev",{useCache:true}).db;
 if(!db)return true;
 return !!await db.collection("Users").findOne({$or:[{id:Number(id)},{deviceId:device}]},{projection:{_id:1}});
}
export async function nativeAccountBanned(id:string){
 const db=mongoose.connection.useDb(process.env.BACKBONE_BACKEND_DB_NAME||"stumblewave_backend_dev",{useCache:true}).db;
 return !!(await db?.collection("Users").findOne({id:Number(id),isBanned:true},{projection:{_id:1}}));
}
async function touch(account:any){
 const now=new Date(), cutoff=new Date(+now-30000);
 const updated=await LPUser.updateOne({_id:account._id,$or:[{LastSeenAt:{$exists:false}},{LastSeenAt:{$lt:cutoff}}]},{$set:{LastSeenAt:now}});
 if(updated.modifiedCount===1)account.LastSeenAt=now;
 return account;
}
export async function resolveSession(token:unknown){
 if(typeof token!=="string"||!token||token.length>4096)return null;
 const native=await LPUser.findOne({AccessToken:token,Provider:{$ne:"backend"},ExpireAt:{$gt:new Date()}});
 if(native){
  // Accounts whose IDs also exist in Backend must not bypass its ban flag.
  const db=mongoose.connection.useDb(process.env.BACKBONE_BACKEND_DB_NAME||"stumblewave_backend_dev",{useCache:true}).db;
  if(db&&/^\d+$/.test(native.UserId)){
   const b=await db.collection("Users").findOne({id:Number(native.UserId)},{projection:{isBanned:1}});
   if(b?.isBanned===true)return null;
  }
  await ensureProfile(native.UserId,native.Nickname);return touch(native);
 }
 const b=await backendIdentity(token);if(!b)return null;
 const [byId,byDevice]=await Promise.all([LPUser.findOne({UserId:b.id}),LPUser.findOne({DeviceIdentifier:b.device})]);
 // The game keeps a stable tournament identity per device, while Backend
 // may assign a different internal numeric id to the same device.  Once the
 // backend token proves ownership of the device, prefer that local account.
 if(byId&&byId.DeviceIdentifier!==b.device&&!byDevice)return null;
 let account=byDevice||byId;
 if(!account){
  // Store a non-usable placeholder rather than copying the Backend bearer token.
  try{account=await LPUser.create({UserId:b.id,DeviceIdentifier:b.device,Nickname:b.nickname,DeviceName:"Backend",DevicePlatform:0,ClientToken:randomBytes(32).toString("hex"),AccessToken:randomBytes(32).toString("hex"),Provider:"backend"});}
  catch(e:any){if(e?.code!==11000)throw e;account=await LPUser.findOne({UserId:b.id,DeviceIdentifier:b.device});}
 }
 if(!account)return null;
 await ensureProfile(b.id,b.nickname);return touch(account);
}
export function localEnrollmentEnabled(){return process.env.ENVIRONMENT==="develop"&&process.env.BACKBONE_ALLOW_STANDALONE_LOGIN==="true";}
