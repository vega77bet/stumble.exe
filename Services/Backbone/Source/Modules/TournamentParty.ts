import {randomInt} from "node:crypto";
import {BackboneUser} from "../Models/BackboneUser";
import {Tournament} from "../Models/Tournament";
const queues=new Map<string,Promise<unknown>>();
export async function partyLock<T>(id:string,fn:()=>Promise<T>):Promise<T>{
 const before=queues.get(id)||Promise.resolve();
 const next=before.catch(()=>{}).then(fn);queues.set(id,next);
 try{return await next;}finally{if(queues.get(id)===next)queues.delete(id);}
}
const base=(id:string)=>"Tournaments."+id;
const self=(u:any)=>({UserId:u.UserId,Username:u.Username,Status:1,IsPartyLeader:true,IsKicked:false});
const info=(u:any,id:string)=>u?.Tournaments?.get(id);
async function load(id:string,uid:string){
 const [t,u]=await Promise.all([Tournament.findOne({TournamentId:id}),BackboneUser.findOne({UserId:uid})]);
 return {t,u,p:info(u,id)};
}
function open(t:any){return !!t&&Date.now()>=+new Date(t.SignupStart)&&Date.now()<+new Date(t.StartTime)-75000&&![2,3,4,5].includes(t.Status);}
async function group(id:string,code:string){
 if(!code)return [];
 return BackboneUser.find({[base(id)+".PartyCode"]:code,[base(id)+".SignedUp"]:true}).sort({UserId:1});
}
function leader(rows:any[],id:string){
 const leaders=rows.filter(u=>info(u,id)?.PartyMembers?.some((m:any)=>m.UserId===u.UserId&&m.IsPartyLeader));
 return leaders.length===1?leaders[0]:null;
}
async function sync(id:string,rows:any[],code:string,lead:string){
 const members=rows.map(u=>({...self(u),IsPartyLeader:u.UserId===lead}));
 if(rows.length){const result=await BackboneUser.bulkWrite(rows.map(u=>({updateOne:{filter:{UserId:u.UserId,[base(id)+".SignedUp"]:true},update:{$set:{[base(id)+".PartyCode"]:code,[base(id)+".PartyMembers"]:members}}}})));
 if(result.matchedCount!==rows.length)throw Error("Party membership changed during update");}
}
async function newCode(id:string){
 for(let i=0;i<20;i++){const code=Array.from({length:6},()=>"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("");if(!await BackboneUser.exists({[base(id)+".PartyCode"]:code}))return code;}
 throw Error("Party code allocation failed");
}
export async function createParty(id:string,uid:string,recreate:boolean){return partyLock(id,async()=>{
 const {t,u,p}=await load(id,uid);if(!open(t)||!u||!p?.SignedUp)return {status:2,partyCode:"",tournamentId:id};
 const rows=p.PartyCode?await group(id,p.PartyCode):[u];
 const l=p.PartyCode?leader(rows,id):u;
 if(!l||l.UserId!==uid||!rows.some(x=>x.UserId===uid))return {status:0,partyCode:"",tournamentId:id};
 const code=p.PartyCode&&!recreate?p.PartyCode:await newCode(id);
 await sync(id,rows,code,uid);return {status:1,partyCode:code,tournamentId:id};
});}
export async function joinParty(id:string,uid:string,code:string){return partyLock(id,async()=>{
 const out=(status:number)=>({status,tournamentId:id});const {t,u,p}=await load(id,uid);
 if(!t||!u||!p?.SignedUp)return out(7);if(!open(t))return out(6);
 if(!/^[A-Z0-9]{6}$/.test(code))return out(3);
 const rows=await group(id,code),l=leader(rows,id);if(!rows.length)return out(2);if(!l)return out(5);
 if(p.PartyCode===code&&rows.some(x=>x.UserId===uid))return out(1);
 if(p.PartyCode)return out(0);if(rows.length>=t.PartySize)return out(4);
 await sync(id,[...rows,u],code,l.UserId);return out(1);
});}
export async function removePartyUnlocked(id:string,uid:string,target:string){
 const out=(status:number)=>({status,tournamentId:id});const {t,u,p}=await load(id,uid);
 if(!open(t)||!u||!p?.SignedUp)return out(0);
 if(!p.PartyCode)return out(uid===target?1:-1);
 const rows=await group(id,p.PartyCode),l=leader(rows,id);
 if(!l||!rows.some(x=>x.UserId===uid)||!rows.some(x=>x.UserId===target))return out(-1);
 if(target!==uid&&l.UserId!==uid)return out(-1);
 const removed=rows.find(x=>x.UserId===target),remaining=rows.filter(x=>x.UserId!==target);
 await sync(id,[removed],"",target);
 // Maintain legacy behavior: leader departure disbands the tournament party.
 if(target===l.UserId){for(const member of remaining)await sync(id,[member],"",member.UserId);}
 else await sync(id,remaining,p.PartyCode,l.UserId);
 return out(1);
}
export async function removeParty(id:string,uid:string,target:string){return partyLock(id,()=>removePartyUnlocked(id,uid,target));}
