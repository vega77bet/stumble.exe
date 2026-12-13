import {Router} from "express";
import {resolveSession} from "../../Modules/Sessions";
import {LPUser} from "../../Models/LPUser";
const App=Router();
App.post("/session/status",async(req,res)=>{
 const account=await resolveSession(req.body?.accessToken);
 if(!account)return res.status(401).json({authenticated:false});
 return res.json({authenticated:true,userId:account.UserId,nickname:account.Nickname,lastSeenAt:account.LastSeenAt,online:!!account.LastSeenAt&&Date.now()-+account.LastSeenAt<90000,sessionPolicy:"one current native token; backend token validated at source"});
});
App.post("/session/logout",async(req,res)=>{
 const token=req.body?.accessToken;if(typeof token!=="string"||!token)return res.status(400).json({});
 // Backend credentials are owned by Backend and cannot be revoked here.
 const r=await LPUser.updateOne({AccessToken:token,Provider:{$ne:"backend"},ExpireAt:{$gt:new Date()}},{$set:{ExpireAt:new Date(0),RefreshExpireAt:new Date(0)},$unset:{RefreshToken:1,LastSeenAt:1}});
 if(r.modifiedCount!==1)return res.status(401).json({message:"No active native session"});
 return res.json({success:true});
});
export default {App,DefaultAPI:"/api/v1"};
