import { pathToFileURL } from "node:url";
import { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readRuntimeConfig } from "../Modules/RuntimeConfig";
import { isReady, runtimeState } from "../Modules/RuntimeState";
import AdminTournamentRouter from "./TournamentAdmin";
import { buildTournament } from "./TournamentAdminValidation";
import e, { NextFunction, Request, Response } from "express";
import fs from "fs/promises";
import path from "path";
import cors from "cors";
import { BODY_SIZE_LIMIT, IS_DEBUG, PORT, PROJECT_NAME } from "../Modules/Constants";
import { msg, warn, toGradient } from "../Modules/Logger";
import { gray, italic, magenta, red } from "colorette";
import { E_NotFound, E_ServerError } from "../Modules/Errors";
import { Register } from "../Modules/Extensions";
import mongoose from "mongoose";
import { CreateTournament } from "./Database";
import { IS_MAINTENANCE } from "../Backbone/Config";
import { Qualify } from "../Backbone/Logic/GetMatches";
import { Tournament } from "../Models/Tournament";
import { BackboneUser } from "../Models/BackboneUser";
import { StartLoop, StopLoop } from "../Backbone/Logic/Internal/Resolving";
import { Bot } from "./Bot";
import { EncryptResponse } from "../Modules/Middleware";
import { TournamentScheduler } from "./Scheduler";
import { TournamentCleaner } from "./Deleter";

export const App = e()
  .disable("etag")
  .disable("x-powered-by")
  .use((req,res,next)=>{res.setHeader("X-Request-Id",randomUUID());next();})
  .use(e.json({ limit: BODY_SIZE_LIMIT }))
  .use(e.urlencoded({ limit: BODY_SIZE_LIMIT, extended: false }))
  .use(cors({ origin: "*" }));
// .use(EncryptResponse);

// ============================================================
// ROTA PARA CRIAR TORNEIO VIA WEB (NOVA)
// ============================================================
// VEGA_CONNECTION_DIAGNOSTICS: metadata only, no body, headers or query string.
const connectionLog = path.join(process.cwd(), "..", "..", "Diagnostics", "Services", "vega-connection-audit.log");
let auditCount = 0;
App.use((req,res,next) => {
  const peer=(req.socket.remoteAddress||"").replace(/^::ffff:/,"");
  const source=peer==="26.59.71.149"?"friend":peer==="26.121.9.189"||peer==="127.0.0.1"||peer==="::1"?"host":null;
  const route=req.path;
  if(source && /^\/(?:api\/v[12]\/)?(?:userLoginExternal|user\/login|user\/config|tournamentGetList|tournamentGetData|tournamentSignup|tournamentGetMatches|gameSessionCreate|gameSessionReportPlacement)$/.test(route) && auditCount<4000){
    auditCount++;
    const start=Date.now();
    res.once("finish",()=>{
      const line=JSON.stringify({time:new Date().toISOString(),source,route,status:res.statusCode,ms:Date.now()-start})+"\n";
      void fs.appendFile(connectionLog,line).catch(()=>{});
    });
  }
  next();
});
App.get("/api/health/live", (_req,res)=>res.status(200).json({status:"alive",phase:runtimeState.phase}));
App.use((req,res,next)=>{
 if(req.path==="/api/health/check")return next();
 if(!isReady(mongoose.connection.readyState))return res.status(503).json({message:"Service temporarily unavailable"});
 next();
});
App.use("/admin", AdminTournamentRouter);
App.post("/create-tournament", async (req, res) => {
    if (!process.env.TOURNAMENT_ADMIN_KEY || req.get("x-stumble-admin-key") !== process.env.TOURNAMENT_ADMIN_KEY) {
        return res.status(403).json({ success: false, error: "Forbidden" });
    }
    try {
        let tournamentData; try { tournamentData = buildTournament(req.body); } catch (e) { return res.status(400).json({success:false,error:(e as Error).message}); }
        // Converte strings para Date
        tournamentData.StartTime = new Date(tournamentData.StartTime);
        tournamentData.SignupStart = new Date(tournamentData.SignupStart);
        
        const result = await CreateTournament(tournamentData);
        res.status(200).json({ success: true, tournament: result });
    } catch (err) {
        console.error("Erro ao criar torneio via web:", err);
        res.status(500).json({ success: false, error: "Internal server error" });
    }
});

// Legacy 0.64 client polls this endpoint before opening the main menu.
App.get("/user/config", (_req, res) => {
  const config = { maintenance: false, serverMaintenance: false, version: "0.64-local", minVersion: "0.64", updateRequired: false };
  res.status(200).json({ ...config, success: true, status: 1, data: config, config });
});
// ============================================================

function MakeGradient(): [string, string] {
  const BaseHue = Math.floor(Math.random() * 360);
  const BaseSaturation = 70 + Math.random() * 20;
  const BaseLightness = 50 + Math.random() * 15;

  const EndHue = (BaseHue + 15 + Math.random() * 30) % 360;
  const EndSaturation = BaseSaturation + (Math.random() * 10 - 5);
  const EndLightness = BaseLightness + (Math.random() * 20 - 10);

  return [ConvertToHex(BaseHue, BaseSaturation, BaseLightness), ConvertToHex(EndHue, EndSaturation, EndLightness)];
}

function ConvertToHex(H: number, S: number, L: number): string {
  const Saturation = S / 100;
  const Lightness = L / 100;

  const C = (1 - Math.abs(2 * Lightness - 1)) * Saturation;
  const X = C * (1 - Math.abs(((H / 60) % 2) - 1));
  const M = Lightness - C / 2;

  let R = 0,
    G = 0,
    B = 0;

  if (H >= 0 && H < 60) {
    R = C;
    G = X;
    B = 0;
  } else if (H >= 60 && H < 120) {
    R = X;
    G = C;
    B = 0;
  } else if (H >= 120 && H < 180) {
    R = 0;
    G = C;
    B = X;
  } else if (H >= 180 && H < 240) {
    R = 0;
    G = X;
    B = C;
  } else if (H >= 240 && H < 300) {
    R = X;
    G = 0;
    B = C;
  } else {
    R = C;
    G = 0;
    B = X;
  }

  const ToHex = (V: number) =>
    Math.round((V + M) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${ToHex(R)}${ToHex(G)}${ToHex(B)}`;
}

async function LoadRoutes(
  Dir: string,
  Routes: Array<{ Path: string; Module: any }> = []
): Promise<Array<{ Path: string; Module: any }>> {
  const Entries = (await fs.readdir(Dir, { withFileTypes: true })).sort((a,b)=>a.name.localeCompare(b.name));

  for (const Entry of Entries) {
      const FullPath = path.join(Dir, Entry.name);

      if (Entry.isDirectory()) {
        await LoadRoutes(FullPath, Routes);
      } else if (Entry.isFile() && (Entry.name.endsWith(".ts") || Entry.name.endsWith(".js"))) {
        try {
          // Adicionamos o "file://" e garantimos que as barras invertidas do Windows não quebrem o import
const Module = await import(pathToFileURL(path.resolve(FullPath)).href);
          if (Module.default?.App) {
            Routes.push({ Path: Entry.name, Module: Module.default });
          } else { throw new Error("Missing route export"); }
        } catch (Err) {
          throw new Error("Failed loading route "+Entry.name,{cause:Err});
        }
      }
  }

  return Routes;
}

let httpServer:Server|undefined;
let shutdownTask:Promise<void>|undefined;
let shutdownTimeout=15000;
async function shutdown(reason:string,exitCode=0):Promise<void>{
 if(shutdownTask)return shutdownTask;
 runtimeState.phase="draining";
 shutdownTask=(async()=>{
  console.log("[lifecycle] shutdown",reason);
  const deadline=setTimeout(()=>{console.error("[lifecycle] shutdown timeout");process.exit(1)},shutdownTimeout);
  deadline.unref();
  try{
   const closed=httpServer?new Promise<void>((resolve,reject)=>{httpServer!.close(err=>err?reject(err):resolve());httpServer!.closeIdleConnections?.();}):Promise.resolve();
   await Promise.all([closed,StopLoop(),TournamentScheduler.Stop(),TournamentCleaner.Stop()]);
   Bot.destroy();await mongoose.disconnect();runtimeState.phase="stopped";
  }catch(e){exitCode=1;console.error("[lifecycle] shutdown failed",e instanceof Error?e.name:"Error");}
  finally{clearTimeout(deadline);process.exit(exitCode);}
 })();return shutdownTask;
}
process.once("SIGINT",()=>void shutdown("SIGINT"));
process.once("SIGTERM",()=>void shutdown("SIGTERM"));
async function Start() {
 const config=readRuntimeConfig();shutdownTimeout=config.shutdownTimeout;
 const RoutesDir=path.join(process.cwd(),"Source","Routes");
 const RoutesList=await LoadRoutes(RoutesDir);
 mongoose.connection.on("error",err=>console.error("[mongo] connection error",err.name));
 mongoose.connection.on("disconnected",()=>console.warn("[mongo] disconnected"));
 mongoose.connection.on("reconnected",()=>console.log("[mongo] reconnected"));
 await mongoose.connect(config.uri,{...(config.tls===undefined?{}:{tls:config.tls}),heartbeatFrequencyMS:10000,family:4,serverSelectionTimeoutMS:config.selectionTimeout,connectTimeoutMS:config.selectionTimeout,waitQueueTimeoutMS:config.selectionTimeout});
 if(runtimeState.phase!=="starting")return;
  // ... o restante do seu código (App.use, etc) continua igual

  App.use((Req: Request, Res: Response, Next: NextFunction) => {
    if (Req.path !== "/api/v1/lobby/team/state") msg(`[HTTP] ${Req.method} ${Req.path}`);
    if (Req.path === "/user/login") Res.on("finish", () => msg(`[HTTP] legacy login status ${Res.statusCode}`));
    if (IS_MAINTENANCE && Req.path !== "/api/health/check") {
      return Res.status(503).json({
        message: "Servers are currently on maintenance. Please try again later.",
      });
    }
    Next();
  });

  App.use(Register);

  for (const { Path, Module } of RoutesList) {
    const MountPath = Module.DefaultAPI || "/";
    App.use(MountPath, Module.App);
    // Raid 0.64 calls the legacy login endpoint without the /api/v1 prefix.
    // Keep the canonical mount and expose the same router at root for that client.
    if (Path === "UserLogin.ts") App.use("/", Module.App);
    const [Start, End] = MakeGradient();
    msg(`Loaded ${italic(toGradient(Path, Start, End))}`);
  }

  App.use((Req, Res) => Res.error(E_NotFound, Req.path));
  App.use((Err: Error, Req: Request, Res: Response, Next: NextFunction) => {
    if(Res.headersSent)return Next(Err);
    const status=(Err as Error & {status?:number}).status;
    if(status===400||status===413||status===415)return Res.status(status).json({errorCode:status===413?"Request body too large":"Invalid request",vars:[]});
    console.error("[HTTP error]",Res.getHeader("X-Request-Id"),Req.method,Req.path,Err.name);
    Res.status(500).json(E_ServerError.package());
  });

  msg(`Connected to ${gray(PROJECT_NAME)} database`);
  // Local mode must not depend on Discord credentials or network access.
  if (process.env.DISABLE_DISCORD !== "true" && process.env.BOT_TOKEN && process.env.CLIENT_ID && process.env.GUILD_ID) {
    Bot.login(process.env.BOT_TOKEN).catch(err => console.error("Discord login failed; tournament server remains online", err.message));
  }
  await new Promise<void>((resolve,reject)=>{
   httpServer=App.listen(config.port,config.host);
   const failed=(err:Error)=>reject(err);httpServer.once("error",failed);
   httpServer.once("listening",()=>{httpServer!.off("error",failed);resolve();});
  });
  if(runtimeState.phase!=="starting")return;
  runtimeState.phase="ready";
  StartLoop();TournamentScheduler.Start();TournamentCleaner.Start();
  msg("Backbone listening on port "+config.port);

}

Start().catch((Err) => {
  console.error("[lifecycle] initialization failed", Err instanceof Error?Err.message:"Error");
  void shutdown("startup failure",1);
});

export { mongoose };
