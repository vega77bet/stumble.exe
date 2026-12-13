import {Router} from "express";
import {resolveSession} from "../../Modules/Sessions";
import {reportResult} from "../../Backbone/Logic/Internal/ResultSettlement";
const App=Router();
App.post("/gameSessionReportPlacement",async(req,res)=>{
 try{
  // Authenticated result settlement is valid in every deployment environment.
  const {matchId,place,accessToken}=req.body||{};
  if(typeof matchId!=="string"||!/^\d{1,32}$/.test(matchId)||!Number.isInteger(place)||place<1||place>32||typeof accessToken!=="string")return res.status(400).json({accepted:false});
  const user=await resolveSession(accessToken);if(!user||!/^\d{1,16}$/.test(user.UserId))return res.status(401).json({accepted:false});
  const r=await reportResult(matchId,user.UserId,place);return res.status(r.status).json(r.body);
 }catch(e){console.error("[placement]",e instanceof Error?e.name:"Error");return res.status(500).json({accepted:false,message:"Result pending; retry"});}
});
export default {App,DefaultAPI:"/api/v1"};
