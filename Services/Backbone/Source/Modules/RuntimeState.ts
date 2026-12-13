export const runtimeState={phase:"starting" as "starting"|"ready"|"draining"|"stopped",startedAt:Date.now()};
export function isReady(dbState:number):boolean{return runtimeState.phase==="ready"&&dbState===1;}
