import type {ITournament} from "../../../Models/Tournament";
export function isLifecycleHeld(t:ITournament, now=Date.now()):boolean{
 if(process.env.ENVIRONMENT==="develop"&&process.env.VEGA_CLASSIC_HUB_TEST_ID===t.TournamentId)return false;
 return t.LifecycleHold===true||(!t.LifecycleManagedAt&&now>+new Date(t.StartTime)+5*60*1000);
}

/** Fixed two-player stages are generated centrally, never allocated by polling. */
export function isFixedDuel(t:ITournament):boolean{
 const p=t.Phases[(t.CurrentPhaseId||1)-1];return !!p&&t.PartySize===1&&t.MaxInvites===2&&t.MaxPlayersPerMatch===2&&p.MaxTeams===2&&((Number(p.PhaseType)===3&&p.GroupCount===1)||(Number(p.PhaseType)===2&&p.RoundCount===1));
}
