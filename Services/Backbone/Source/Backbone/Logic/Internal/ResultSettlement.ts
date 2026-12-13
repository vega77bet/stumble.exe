import mongoose from "mongoose";
import { Match } from "../../../Models/Matches";
import { Tournament,ITournament } from "../../../Models/Tournament";
import { BackboneUser } from "../../../Models/BackboneUser";
import { TournamentStatus as S,TournamentMatchStatus as M,TournamentPhaseType as P } from "../../Config";
import { isFixedDuel,isLifecycleHeld } from "./LifecyclePolicy";
import { partyLock } from "../../../Modules/TournamentParty";
import { normalizeResult,Placement } from "./ResultValidation";
import { UpdatePositions } from "./Phase";
import { GetRoundConfig } from "../../Settings/Rules";
const prefix=(id:string)=>"Tournaments."+id;
const member=(u:any)=>u["@user-id"];
const team=(u:any)=>u["@team-id"];
const winner=(u:any)=>u["@match-winner"]==="1";
const terminal=[M.Closed,M.GameFinished,M.MatchFinished];
function history(m:any){return {id:m.id,secret:m.secret,deadline:m.deadline,matchid:m.matchid,phaseid:m.phaseid,groupid:m.groupid,roundid:m.roundid,playedgamecount:m.playedgamecount,status:M.Closed,tournamentid:m.tournamentid,users:m.users}}
function active(t:ITournament,m:any){return !isLifecycleHeld(t)&&t.Status===S.Running&&t.CurrentPhaseId===m.phaseid;}
const result=(status:number,accepted:boolean,settled:boolean,message:string)=>({status,body:{accepted,settled,message}});
async function hold(t:ITournament,reason:string){
 await Tournament.updateOne({_id:t._id,Status:S.Running},{$set:{LifecycleHold:true}});
 console.warn("[result-review]",t.TournamentId,reason);
}
async function commit(m:any,t:ITournament,order:string[],digest:string,reason:"consensus"|"walkover"){
 const ranked=m.users.map(u=>{const i=order.indexOf(team(u)),win=i===0;return {...u,"@match-winner":win?"1":"0","@match-points":win?"1":"0","@team-score":i<0?"0":String(order.length-i)};});
 const status=reason==="consensus"?M.GameInProgress:m.status;
 await Match.updateOne({id:m.id,status,resultState:{$exists:false}},{$set:{users:ranked,status:M.GameFinished,playedgamecount:reason==="consensus"?1:0,resultState:"pending",resultDigest:digest,resultReason:reason}});
 await reconcile(m.id,t);
}
async function nextBracket(m:any,t:ITournament,winners:any[]){
 const next=await Match.findOne({tournamentid:m.tournamentid,phaseid:m.phaseid,groupid:0,roundid:m.roundid+1,matchid:Math.ceil(m.matchid/2)}).lean();
 if(!next)throw Error("Expected next bracket slot missing");
 const slot=String((m.matchid-1)%2+1),existing=next.users.filter(u=>team(u)===slot);
 if(existing.length&&existing.map(member).sort().join(",")!==winners.map(member).sort().join(","))throw Error("Bracket slot conflict");
 if(!existing.length){
  const entries=winners.map(u=>({...u,"@team-id":slot,"@checked-in":"0","@match-winner":"0","@match-points":"0","@team-score":"0","@user-score":"0","@team-points":"0","@user-points":"0"}));
  const count=new Set([...next.users,...entries].map(team)).size;
  const cfg=GetRoundConfig(t,m.phaseid,m.roundid+1);
  const patch:any={status:count===2?M.GameReady:M.WaitingForOpponent};
  if(count===2)patch.deadline=new Date(Date.now()+cfg.MaxLength*60000);
  const updated=await Match.updateOne({id:next.id,status:{$in:[M.Created,M.WaitingForOpponent]},"users.@team-id":{$ne:slot},"users.@user-id":{$nin:entries.map(member)}},{$push:{users:{$each:entries}},$set:patch});
  if(updated.modifiedCount!==1)throw Error("Bracket allocation changed");
 }
 return Match.findOne({id:next.id}).lean();
}
// A two-team group plays every configured round, including rematches.
async function nextDuelRound(m:any,t:ITournament){
 const phase=t.Phases[m.phaseid-1];
 if(Number(phase.PhaseType)!==P.RoundRobin||phase.MaxTeams!==2||t.MaxPlayersPerMatch!==2||phase.GroupCount!==1||m.roundid>=phase.RoundCount)return null;
 const ids=m.users.map(member).sort();if(ids.length!==2*t.PartySize||new Set(ids).size!==ids.length||new Set(m.users.map(team)).size!==2)throw Error("Invalid duel roster");
 const next=await Match.findOne({tournamentid:m.tournamentid,phaseid:m.phaseid,groupid:m.groupid,roundid:m.roundid+1,matchid:1}).lean();
 if(!next)throw Error("Expected next duel slot missing");
 if(next.users.length){
  if(next.users.map(member).sort().join(",")!==ids.join(","))throw Error("Duel roster conflict");
  return next;
 }
 const users=m.users.map(u=>({...u,"@checked-in":"0","@match-winner":"0","@match-points":"0","@team-score":"0","@user-score":"0","@team-points":"0","@user-points":"0"}));
 const cfg=GetRoundConfig(t,m.phaseid,m.roundid+1);
 const w=await Match.updateOne({id:next.id,status:M.Created,"users.0":{$exists:false}},{$set:{users,status:M.GameReady,deadline:new Date(Date.now()+cfg.MaxLength*60000)}});
 if(w.modifiedCount!==1)throw Error("Duel slot changed");
 return Match.findOne({id:next.id}).lean();
}
async function recordPrize(t:ITournament,m:any,uid:string,place:number){
 const amount=(t.Prizes||[]).filter(p=>p.position===place).reduce((n,p)=>n+p.amount,0);
 if(!Number.isSafeInteger(amount)||amount<0)throw Error("Invalid configured prize");
 if(!amount)return;
 const db=mongoose.connection.db;if(!db)throw Error("Database unavailable");
 const key=t.TournamentId+":"+uid;
 const ledger=db.collection<any>("tournament_prize_entitlements");
 await ledger.updateOne({_id:key},{$setOnInsert:{tournamentId:t.TournamentId,userId:uid,matchId:m.id,place,amount,currency:"gems",status:"pending_authority",createdAt:new Date()}},{upsert:true});
 const receipt=await ledger.findOne({_id:key});if(!receipt||receipt.amount!==amount||receipt.place!==place||receipt.matchId!==m.id)throw Error("Prize entitlement conflict");
}
async function reconcile(id:string,t:ITournament){
 const m=await Match.findOne({id}).lean();if(!m||m.resultState!=="pending")return;
 if(!active(t,m))return;
 const p=t.Phases[m.phaseid-1];if(!p)throw Error("Missing phase");
 const bracket=Number(p.PhaseType)===P.SingleEliminationBracket;
 const winners=m.users.filter(winner);if(!winners.length)throw Error("Missing verified winner");
 if(bracket&&(t.MaxPlayersPerMatch!==2||winners.length!==t.PartySize))throw Error("Unsupported bracket roster");
 const last=m.roundid===p.RoundCount,final=bracket&&last&&m.phaseid===t.Phases.length;
 const next=bracket&&!last?await nextBracket(m,t,winners):!bracket?await nextDuelRound(m,t):null;
 for(const u of m.users){
  const uid=member(u),base=prefix(t.TournamentId),q={UserId:uid,[base+".SignedUp"]:true};
  if(!await BackboneUser.exists(q))throw Error("Missing registered profile");
  await BackboneUser.updateOne({...q,[base+".UserMatches.id"]:{$ne:m.id}},{$push:{[base+".UserMatches"]:history(m)}});
  await BackboneUser.updateOne({...q,[base+".UserMatch.id"]:m.id},{$set:{[base+".UserMatch"]:null}});
  if(bracket){
   const all=await Match.find({tournamentid:t.TournamentId,phaseid:m.phaseid,"users.@user-id":uid,status:{$in:terminal}}).lean();
   const played=all.map(x=>x.users.find(v=>member(v)===uid)).filter(Boolean),wins=played.filter(winner).length,losses=played.length-wins;
   const profile=await BackboneUser.findOne(q);const info=profile?.Tournaments.get(t.TournamentId);if(!info)throw Error("Profile missing");
   const positions=info.UserPosition.filter(v=>v.phaseid!==m.phaseid||v.groupid!==0);
   positions.push({phaseid:m.phaseid,groupid:0,totalrounds:played.length,totalpoints:wins,matchloses:losses,rankposition:winner(u)?1:2,sameposition:0});
   await BackboneUser.updateOne(q,{$set:{[base+".UserPosition"]:positions,[base+".KnockedOut"]:!winner(u)}});
   if(final){
    const place=winner(u)?1:2;
    if(place===1)await BackboneUser.updateOne({...q,[base+".FinalPlace"]:{$ne:1}},{$inc:{TournamentsWon:1},$set:{[base+".FinalPlace"]:1}});
    else await BackboneUser.updateOne(q,{$set:{[base+".FinalPlace"]:place}});
    await recordPrize(t,m,uid,place);
   }
  }
 }
 if(next){
  for(const uid of next.users.map(member))await BackboneUser.updateOne({UserId:uid,[prefix(t.TournamentId)+".SignedUp"]:true,$or:[{[prefix(t.TournamentId)+".UserMatch"]:null},{[prefix(t.TournamentId)+".UserMatch.id"]:next.id}]},{$set:{[prefix(t.TournamentId)+".UserMatch"]:{...history(next),status:next.status}}});
 }
 if(!bracket)await UpdatePositions(t.TournamentId,m.phaseid,m.groupid);
 // Keep the durable pending marker until all projections and final winner have been written.
 if(final){
  await Tournament.updateOne({_id:t._id,Status:S.Running,CurrentPhaseId:m.phaseid},{$set:{Winners:winners.map(u=>({userId:member(u),nick:u["@nick"]}))}});
 }
 await Match.updateOne({id:m.id,resultState:"pending"},{$set:{status:M.Closed,resultState:"applied"}});
}

// Repair only a partial, not-started duel after a confirmed previous round.
// Never alter an existing result or an in-progress game.
export async function recoverDuelRoster(t:ITournament){
 if(isLifecycleHeld(t)||t.Status!==S.Running)return;
 const p=t.Phases[t.CurrentPhaseId-1];
 if(!p||Number(p.PhaseType)!==P.RoundRobin||p.MaxTeams!==2||p.GroupCount!==1||t.MaxPlayersPerMatch!==2||t.PartySize!==1)return;
 const id=t.TournamentId,base=prefix(id);
 const roster=(await BackboneUser.find({[base+".SignedUp"]:true}).select("UserId").lean()).map(u=>u.UserId).sort();
 if(roster.length!==2)return;
 const matches=await Match.find({tournamentid:id,phaseid:t.CurrentPhaseId}).sort({roundid:1,matchid:1}).lean();
 const current=matches.find(m=>!terminal.includes(m.status));
 if(!current||current.roundid<=1||![M.Created,M.WaitingForOpponent,M.GameReady].includes(current.status)||current.resultState||current.playedgamecount!==0)return;
 const prev=matches.find(m=>m.roundid===current.roundid-1&&m.resultState==="applied"&&m.resultReason==="consensus"&&terminal.includes(m.status));
 if(!prev||prev.users.map(member).sort().join(",")!==roster.join(",")||current.users.some(u=>!roster.includes(member(u))))return;
 if(current.users.length===2)return;
 const existing=current.users[0],slot=existing?team(existing):"1";
 if(existing&&!["1","2"].includes(slot))return;
 const entries=roster.map((uid,i)=>{const old=prev.users.find(u=>member(u)===uid);return existing&&member(existing)===uid?existing:{...old,"@team-id":existing?(slot==="1"?"2":"1"):String(i+1),"@checked-in":"0","@match-winner":"0","@match-points":"0","@team-score":"0","@user-score":"0","@team-points":"0","@user-points":"0"}});
 const cfg=GetRoundConfig(t,current.phaseid,current.roundid);
 const updated=await Match.findOneAndUpdate({id:current.id,status:current.status,resultState:{$exists:false},playedgamecount:0,users:{$size:current.users.length}},{$set:{users:entries,status:M.GameReady,deadline:new Date(Date.now()+cfg.MaxLength*60000)}},{new:true}).lean();
 if(!updated)return;
 for(const uid of roster)await BackboneUser.updateOne({UserId:uid,[base+".SignedUp"]:true,$or:[{[base+".UserMatch"]:null},{[base+".UserMatch.id"]:current.id}]},{$set:{[base+".UserMatch"]:{...history(updated),status:updated.status}}});
 console.log("[duel-recovery] restored roster",id,current.roundid);
}

export async function recoverResults(t:ITournament){
 if(isLifecycleHeld(t)||t.Status!==S.Running)return;
 for(const m of await Match.find({tournamentid:t.TournamentId,resultState:"pending"}).select("id").lean())await reconcile(m.id,t);
 for(const m of await Match.find({tournamentid:t.TournamentId,phaseid:t.CurrentPhaseId,status:M.GameInProgress,resultState:{$exists:false},resultCandidate:{$exists:true}}).lean()){
  const n=normalizeResult(m.resultCandidate,m.users);if(n&&m.users.every(u=>m.resultReports?.[member(u)]===n.digest))await commit(m,t,n.order,n.digest,"consensus");
 }
}
export async function expireUncertain(t:ITournament){
 if(isLifecycleHeld(t))return;
 const rows=await Match.find({tournamentid:t.TournamentId,phaseid:t.CurrentPhaseId,deadline:{$lt:new Date()},status:{$in:[M.GameReady,M.WaitingForOpponent,M.GameInProgress]}, "users.0":{$exists:true}}).lean();
 for(const m of rows){
  if(m.status===M.GameInProgress){await hold(t,"unconfirmed in-progress result");return;}
  if(isFixedDuel(t)){
   const roster=(await BackboneUser.find({[prefix(t.TournamentId)+".SignedUp"]:true}).select("UserId").lean()).map(u=>u.UserId).sort();
   if(roster.length!==2||m.users.map(member).sort().join(",")!==roster.join(",")||new Set(m.users.map(team)).size!==2){await hold(t,"incomplete or invalid duel roster at deadline");return;}
  }
  const teams=[...new Set(m.users.map(team))],full=teams.filter(k=>m.users.filter(u=>team(u)===k).length===t.PartySize&&m.users.filter(u=>team(u)===k).every(u=>u["@checked-in"]==="1"));
  // Only award a walkover when one entire team checked in and every other team is wholly absent.
  if(full.length===1&&teams.every(k=>k===full[0]||m.users.filter(u=>team(u)===k).every(u=>u["@checked-in"]==="0"))){
   await commit(m,t,[full[0],...teams.filter(k=>k!==full[0])],"walkover:"+m.id,"walkover");
  }else{await hold(t,"ambiguous attendance");return;}
 }
}
export async function reportResult(matchId:string,uid:string,raw:Placement[]|number){
 const initial=await Match.findOne({id:matchId}).select("tournamentid").lean();if(!initial)return result(404,false,false,"Match not found");
 return partyLock(initial.tournamentid,async()=>{
  const m=await Match.findOne({id:matchId}).lean(),t=await Tournament.findOne({TournamentId:initial.tournamentid});
  if(!/^\d{1,16}$/.test(uid)||!m||!t||isLifecycleHeld(t)||t.Status===S.Canceled||!m.users.some(u=>member(u)===uid))return result(403,false,false,"Match unavailable");
  if(!await BackboneUser.exists({UserId:uid,[prefix(t.TournamentId)+".SignedUp"]:true}))return result(403,false,false,"Not registered");
  if(!m.users.every(u=>u["@checked-in"]==="1"))return result(409,false,false,"Check-in incomplete");
  if(m.resultState&&m.resultReason!=="consensus")return result(409,false,false,"Result already resolved");
  if(!m.resultState&&(!active(t,m)||m.status!==M.GameInProgress||+new Date(m.deadline)<Date.now()))return result(409,false,false,"Match is not in progress");
  let normalized:ReturnType<typeof normalizeResult>;
  if(typeof raw==="number"){
   if(t.PartySize!==1||m.users.length!==2||new Set(m.users.map(team)).size!==2||![1,2].includes(raw))return result(400,false,false,"Unsupported placement");
   const k="vegaPlacements."+uid;
   if(!m.resultState)await Match.updateOne({id:matchId,status:M.GameInProgress,[k]:{$exists:false}},{$set:{[k]:raw}});
   const fresh=await Match.findOne({id:matchId}).lean();
   if(fresh?.vegaPlacements?.[uid]!==raw)return result(409,false,false,"Conflicting report");
   const rows=m.users.map(u=>({userId:member(u),teamId:team(u),place:fresh.vegaPlacements?.[member(u)]}));
   if(rows.some(u=>u.place===undefined))return result(200,true,false,"Waiting for opponent");
   normalized=normalizeResult(rows,m.users);
   if(!normalized)return result(409,false,false,"Conflicting placements");
  }else{
   normalized=normalizeResult(raw,m.users);if(!normalized)return result(400,false,false,"Invalid result roster or placement");
  }
  if(m.resultState){
   if(m.resultDigest!==normalized.digest)return result(409,false,false,"Result conflict");
   if(m.resultState==="pending")await reconcile(matchId,t);
   return result(200,true,(await Match.findOne({id:matchId}).lean())?.resultState==="applied","Result already recorded");
  }
  await Match.updateOne({id:matchId,status:M.GameInProgress,resultCandidate:{$exists:false}},{$set:{resultCandidate:normalized.canonical}});
  const key="resultReports."+uid;
  await Match.updateOne({id:matchId,status:M.GameInProgress,[key]:{$exists:false}},{$set:{[key]:normalized.digest}});
  // Independent 1v1 placements supply both confirmations; all-roster reports require every participant.
  if(typeof raw==="number")for(const u of m.users)await Match.updateOne({id:matchId,status:M.GameInProgress,["resultReports."+member(u)]:{$exists:false}},{$set:{["resultReports."+member(u)]:normalized.digest}});
  const fresh=await Match.findOne({id:matchId}).lean();
  if(fresh.resultReports?.[uid]!==normalized.digest||Object.values(fresh.resultReports||{}).some(x=>x!==normalized.digest))return result(409,false,false,"Conflicting reports; review required");
  if(!m.users.every(u=>fresh.resultReports?.[member(u)]===normalized.digest))return result(200,true,false,"Waiting for confirmations");
  await commit(fresh,t,normalized.order,normalized.digest,"consensus");
  return result(200,true,(await Match.findOne({id:matchId}).lean())?.resultState==="applied","Result recorded");
 });
}
