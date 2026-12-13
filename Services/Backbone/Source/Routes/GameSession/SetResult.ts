import {Router} from "express";
import {XMLParser,XMLValidator} from "fast-xml-parser";
import {ForService,ServiceType} from "../../Modules/Service";
import {resolveSession} from "../../Modules/Sessions";
import {reportResult} from "../../Backbone/Logic/Internal/ResultSettlement";
const App=Router();App.use(ForService(ServiceType.Public));
App.post("/gameSessionSetResult",async(req,res)=>{
 try{
  const {gameSessionId,gameSessionData,accessToken}=req.body||{};
  if(typeof gameSessionId!=="string"||typeof gameSessionData!=="string"||gameSessionData.length>65536||typeof accessToken!=="string")return res.status(400).json({accepted:false});
  const reporter=await resolveSession(accessToken);if(!reporter)return res.status(401).json({accepted:false});
  let xml=Buffer.from(gameSessionData,"base64").toString("utf8");if(!xml.trim().startsWith("<"))xml=decodeURIComponent(gameSessionData);
  if(xml.length>65536||/<!DOCTYPE|<!ENTITY/i.test(xml)||XMLValidator.validate(xml)!==true)return res.status(400).json({accepted:false});
  const data=new XMLParser({ignoreAttributes:false,attributeNamePrefix:"",parseTagValue:false,parseAttributeValue:false,processEntities:false}).parse(xml)?.data?.["game-session"];
  const id=data?.["tournament-match-id"];if(typeof id!=="string"||!/^\d{1,32}$/.test(id)||id!==gameSessionId)return res.status(400).json({accepted:false});
  const users=Array.isArray(data.user)?data.user:[data.user];
  if(users.some(u=>!u||typeof u["user-id"]!=="string"||typeof u["team-id"]!=="string"||typeof u.place!=="string"||!/^\d{1,2}$/.test(u.place)))return res.status(400).json({accepted:false});
  const r=await reportResult(id,reporter.UserId,users.map(u=>({userId:u["user-id"],teamId:u["team-id"],place:Number(u.place)})));
  return res.status(r.status).json({...r.body,matchId:id});
 }catch(e){console.error("[result]",e instanceof Error?e.name:"Error");return res.status(500).json({accepted:false,message:"Result pending; retry"});}
});
export default {App,DefaultAPI:"/api/v1"};
