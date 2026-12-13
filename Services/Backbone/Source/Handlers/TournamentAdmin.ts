import { Router, Request, Response, NextFunction } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { catalog, buildTournament } from "./TournamentAdminValidation";
import { CreateTournament } from "./Database";
import { Tournament } from "../Models/Tournament";
import { TournamentScheduler, ScheduleType } from "./Scheduler";
const router=Router();
const csrf=randomBytes(32).toString("hex");
const root=path.join(process.cwd(),"AdminWeb");
function local(req:Request,res:Response,next:NextFunction){
  const ip=req.socket.remoteAddress;const host=req.get("host")||"";
  if(!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(ip||"")||! /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return res.status(403).send("Painel disponível somente neste computador.");
  res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
  // Override the global CORS header for all administration resources.
  res.removeHeader("Access-Control-Allow-Origin");
  next();
}
function mutate(req:Request,res:Response,next:NextFunction){
  const origin=req.get("origin"),token=req.get("x-admin-csrf")||"";
  if(origin!=="http://"+req.get("host")||! /^[a-f0-9]{64}$/.test(token)||!timingSafeEqual(Buffer.from(token),Buffer.from(csrf)))return res.status(403).json({error:"Origem ou sessão inválida."});
  if(!req.is("application/json"))return res.status(415).json({error:"JSON obrigatório."});
  next();
}
router.use(local);
router.get("/",(_req,res)=>res.sendFile(path.join(root,"index.html")));
router.get("/app.js",(_req,res)=>res.sendFile(path.join(root,"app.js")));
router.get("/style.css",(_req,res)=>res.sendFile(path.join(root,"style.css")));
router.get("/api/catalog",(_req,res)=>res.json({...catalog,csrf,discord:{enabled:process.env.DISABLE_DISCORD!=="true",configured:!!(process.env.BOT_TOKEN&&process.env.CLIENT_ID&&process.env.GUILD_ID)}}));
router.get("/api/tournaments",async(_req,res)=>{
  const rows=await Tournament.find().sort({StartTime:-1}).limit(200).select("TournamentId TournamentName TournamentColor Region Status MaxInvites CurrentInvites PartySize StartTime SignupStart Phases").lean();
  res.json(rows);
});
router.post("/api/preview",mutate,(req,res)=>{try{res.json({tournament:buildTournament(req.body)});}catch(e){res.status(400).json({error:(e as Error).message});}});
router.post("/api/tournaments",mutate,async(req,res)=>{
  let input;try{input=buildTournament(req.body);}catch(e){return res.status(400).json({error:(e as Error).message});}
  try{const saved=await CreateTournament(input);res.status(201).json({id:saved.TournamentId,name:saved.TournamentName});}catch(e){console.error("[AdminWeb] create failed",e);res.status(500).json({error:"Não foi possível salvar o torneio."});}
});
export default router;
