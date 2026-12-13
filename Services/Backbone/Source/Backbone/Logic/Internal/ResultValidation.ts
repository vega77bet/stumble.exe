import {createHash} from "node:crypto";
export type Placement={userId:string;teamId:string;place:number};
export function normalizeResult(raw:Placement[],roster:any[]){
 if(!Array.isArray(raw)||raw.length!==roster.length||raw.length<2||raw.length>32||new Set(raw.map(u=>u.userId)).size!==raw.length)return null;
 if(raw.some(u=>typeof u.userId!=="string"||typeof u.teamId!=="string"||!Number.isInteger(u.place)||u.place<1||u.place>roster.length||!roster.some(r=>r["@user-id"]===u.userId&&r["@team-id"]===u.teamId)))return null;
 const teams=new Map<string,number>();for(const u of raw)teams.set(u.teamId,Math.min(teams.get(u.teamId)??Infinity,u.place));
 const order=[...teams.entries()].sort((a,b)=>a[1]-b[1]);if(new Set(order.map(x=>x[1])).size!==order.length)return null;
 const canonical=[...raw].sort((a,b)=>a.userId.localeCompare(b.userId,"en"));
 return {digest:createHash("sha256").update(JSON.stringify(canonical)).digest("hex"),order:order.map(x=>x[0]),canonical};
}
