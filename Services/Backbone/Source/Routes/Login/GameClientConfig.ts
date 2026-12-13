import {Router} from "express";
import {resolveSession} from "../../Modules/Sessions";
const App=Router();
App.get("/gameClientConfig",async(req,res)=>{
 const user=await resolveSession(req.get("access_token")||"");
 if(!user)return res.status(401).json({message:"Unauthorized"});
 return res.json({gameId:"8561191D-03B7-423E-B779-D2F6E77A3A45",minimumVersion:"0.71",userId:user.UserId});
});
export default {App,DefaultAPI:"/api/v1"};
