import {Router} from "express";
import j from "joi";
import {ValidateBody,ValidateHeaders} from "../../Modules/Middleware";
import {resolveSession} from "../../Modules/Sessions";
import {removeParty} from "../../Modules/TournamentParty";
const App=Router();
const headers=j.object({backbone_app_id:j.string().valid("8561191D-03B7-423E-B779-D2F6E77A3A45").required(),"x-unity-version":j.string().required(),access_token:j.string().required()}).unknown(true);
const body=j.object({tournamentId:j.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).required(),accessToken:j.string().required(),removeUserId:j.string().pattern(/^\d{1,16}$/).required()}).unknown(true);
App.post("/tournamentPartyRemoveUser",ValidateHeaders(headers),ValidateBody(body),async(req,res)=>{
 const id=String(req.body.tournamentId),token=req.body.accessToken;
 if(req.get("access_token")!==token)return res.status(401).json({message:"Unauthorized"});
 const user=await resolveSession(token);if(!user)return res.status(401).json({message:"Unauthorized"});
 return res.json(await removeParty(id,user.UserId,req.body.removeUserId));
});
export default {App,DefaultAPI:"/api/v1"};
