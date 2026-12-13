import {isLifecycleHeld} from "./LifecyclePolicy";
import {Tournament,ITournament} from "../../../Models/Tournament";
import {BackboneUser} from "../../../Models/BackboneUser";
import {Match} from "../../../Models/Matches";
import {TournamentStatus as S,TournamentMatchStatus as M} from "../../Config";
import {GetNextPhaseStarted} from "../../Settings/Properties";
import {GenerateBracketMatches} from "../GetMatches";
import {partyLock} from "../../../Modules/TournamentParty";
export async function refreshTournament(id:string):Promise<ITournament|null>{
 return partyLock(id,async()=>{
  let t=await Tournament.findOne({TournamentId:id});if(!t)return null;
  if([S.Canceled,S.Finished].includes(t.Status))return t;
  const now=Date.now(),start=+new Date(t.StartTime),opens=+new Date(t.SignupStart);
  // A legacy tournament overdue at rollout is not restarted automatically.
  // Recovery and explicit rescheduling are separate administrative operations.
  if(isLifecycleHeld(t,now))return t;
  const count=await BackboneUser.countDocuments({["Tournaments."+id+".SignedUp"]:true});
  const status=t.Status===S.Running?S.Running:now<opens?S.NotStarted:now<start-75000?S.InvitationOpen:now<start?S.InvitationClose:S.Running;
  const update:any={CurrentInvites:count,Status:status,LifecycleManagedAt:t.LifecycleManagedAt||new Date(now)};
  if(status===S.Running&&!t.CurrentPhaseStarted){
   update.CurrentPhaseId=1;update.CurrentPhaseStarted=new Date(start);update.NextPhaseStarted=new Date(start+await GetNextPhaseStarted(t,1));
  }
  t=await Tournament.findOneAndUpdate({_id:t._id,Status:t.Status,CurrentPhaseId:t.CurrentPhaseId},{$set:update},{new:true});
  if(!t)return Tournament.findOne({TournamentId:id});
  if(t.Status===S.Running){
   await GenerateBracketMatches(t);
   const phase=t.CurrentPhaseId||1;
   // Never finish from an empty future-round placeholder or one completed early match.
   if(phase===t.Phases.length){
    const last=t.Phases[phase-1]?.RoundCount||1;
    const matches=await Match.find({tournamentid:id,phaseid:phase}).select("roundid status users").lean();
    const final=matches.filter(m=>m.roundid===last&&m.users.length>0);
    const active=matches.some(m=>m.users.length>0&&![M.Closed,M.GameFinished,M.MatchFinished].includes(m.status));
    if(final.length&&!active&&final.every(m=>[M.Closed,M.GameFinished,M.MatchFinished].includes(m.status))&&t.Winners?.length&&!await Match.exists({tournamentid:id,resultState:"pending"})){
     await Tournament.updateOne({_id:t._id,Status:S.Running,CurrentPhaseId:phase},{$set:{Status:S.Finished}});
     t=await Tournament.findById(t._id);
    }
   }
  }
  return t;
 });
}
