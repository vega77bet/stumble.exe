import { Scenes, SceneTypes, Emotes, Regions } from "../Backbone/Config";
import { GeneratePrizepoolId } from "../Modules/Extensions";
import type { TournamentInput } from "../Models/Tournament";

export const formats = [{id:1,name:"Arena"},{id:2,name:"Eliminação simples"},{id:3,name:"Todos contra todos (Round Robin)"}];
export const catalog = {
  maps:Object.entries(Scenes).map(([name,id])=>({name,id,type:(SceneTypes as any)[id]||"Outro"})),
  regions:Object.entries(Regions).map(([name,id])=>({name,id})),
  emotes:Object.entries(Emotes).filter(([k,v])=>typeof v==="number" && v>0).map(([name,id])=>({name,id})),
  formats, types:[{id:0,name:"Normal"},{id:1,name:"Premium"},{id:2,name:"Privado"},{id:3,name:"Teste"}],
};
const specialNames=["Hug","Charged Hug","Kick","Wet Kick","Punch","Fire Punch","Banana","Golden Banana","MrBeast Case","Ball","Invisibility","Beast Lightning","Toss a Block","Snowball Throw","Spatula Slap","Karate Chop","Force Shield"];
function fail(message:string):never {throw new Error(message);}
function integer(value:any,name:string,min:number,max:number):number{
  if(value===null||value===undefined||value===""||typeof value==="boolean")fail(name+": obrigatório.");
  const n=Number(value); if(!Number.isSafeInteger(n)||n<min||n>max)fail(name+": use um inteiro entre "+min+" e "+max+".");return n;
}
function url(value:any,name:string):string{
  const s=String(value||"").trim(); if(!s)return "";
  if(s.length>1000)fail(name+": URL muito longa.");
  try {const u=new URL(s);if(!["https:","http:"].includes(u.protocol)||u.username||u.password)throw Error();return u.href;}catch{fail(name+": URL HTTP(S) inválida.");}
}
export function normalizeEmotes(values:any):number[]{
  if(!Array.isArray(values))fail("Emotes: lista inválida.");
  const out=new Set<number>();
  const presets:Record<number,string[]>={
    [-1]:[],[-2]:["Punch","Fire Punch"],[-3]:["Punch","Fire Punch","Kick","Wet Kick"],
    [-4]:["Banana","Golden Banana"],[-5]:["Hug","Charged Hug"],[-6]:["Kick","Wet Kick"],[-7]:["Punch","Fire Punch","Banana","Golden Banana"]
  };
  for(const value of values){
    const id=integer(value,"Emote",-100,255);
    if(id===0||id===-100)return [0];
    if(id<0){if(!presets[id])fail("Preset de emote desconhecido.");for(const n of specialNames)if(!presets[id].includes(n)){const e=(Emotes as any)[n];if(Number.isInteger(e)&&e>0)out.add(e);}}
    else if(catalog.emotes.some(x=>x.id===id))out.add(id);else fail("Emote desconhecido: "+id);
  }
  return [...out].sort((a,b)=>a-b);
}
export function buildTournament(raw:any, now=new Date()):TournamentInput{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))fail("Dados inválidos.");
  const name=String(raw.TournamentName||"").trim();if(!name||name.length>80)fail("Nome: 1 a 80 caracteres.");
  const max=integer(raw.MaxInvites,"Vagas",2,4096);
  const party=integer(raw.PartySize,"Jogadores por equipe",1,4);
  const min=integer(raw.MinPlayersPerMatch,"Mínimo de equipes por partida",2,32);
  const maxMatch=integer(raw.MaxPlayersPerMatch,"Máximo de equipes por partida",min,Math.floor(32/party));
  if(max%party!==0||max/party<maxMatch)fail("Vagas devem formar equipes completas e pelo menos uma partida.");
  if(min!==maxMatch)fail("Nesta versão, mínimo e máximo por partida devem ser iguais para evitar partidas iniciadas incompletas.");
  if(!raw.SignupStart||!raw.StartTime)fail("Datas obrigatórias."); const signup=new Date(raw.SignupStart);const start=new Date(raw.StartTime);
  if(!Number.isFinite(+signup)||!Number.isFinite(+start)||+start<=+now+75000||+signup>=+start-75000)fail("Início futuro e inscrições abertas antes dos 75 segundos finais.");
  const region=String(raw.Region||"");if(!catalog.regions.some(x=>x.id===region))fail("Região inválida.");
  const type=integer(raw.TournamentType,"Tipo",0,3);
  const fee=integer(raw.EntryFee??0,"Taxa",0,0);
  const color=String(raw.TournamentColor||"#5865f2");if(!/^#[0-9a-f]{6}$/i.test(color))fail("Cor hexadecimal inválida.");
  if(!Array.isArray(raw.Phases)||raw.Phases.length<1||raw.Phases.length>8)fail("Configure de 1 a 8 fases.");
  let previous=max/party;
  const phases=raw.Phases.map((p:any,i:number)=>{
    const label="Fase "+(i+1);
    const phaseType=integer(p.PhaseType,label+" formato",1,3);
    const isPhase=phaseType!==2;
    const teams=integer(p.MaxTeams??previous,label+" equipes",maxMatch,Math.min(previous,isPhase?4096:256));
    if(i===0&&teams!==previous)fail("A primeira fase deve acomodar todas as equipes inscritas.");
    if(i>0&&teams>previous)fail(label+": quantidade de equipes não pode aumentar na fase seguinte.");
    const groups=isPhase?integer(p.GroupCount??1,label+" grupos",1,Math.floor(teams/maxMatch)):1;
    if(i>0&&teams%Number(raw.Phases[i-1].GroupCount||1)!==0)fail(label+": equipes devem dividir igualmente entre os grupos anteriores.");
    if(!isPhase&&i!==raw.Phases.length-1)fail("Use a fase eliminatória como última fase.");
    let rounds=integer(p.RoundCount,label+" rodadas",1,50);
    if(!Array.isArray(p.Maps)||!p.Maps.length||p.Maps.length>50||p.Maps.some((m:any)=>!catalog.maps.some(x=>x.id===m)))fail(label+": selecione mapas do catálogo.");
    if(!isPhase){
      if(maxMatch!==2)fail(label+": a chave eliminatória atual suporta somente duas equipes por partida. Para FFA use Arena ou Round Robin.");
      rounds=Math.ceil(Math.log2(teams));
    }
    previous=teams;
    return {PhaseType:phaseType,Maps:[...p.Maps],IsPhase:isPhase,GroupCount:groups,MaxLoses:1,MaxTeams:teams,RoundCount:rounds};
  });
  const props=raw.Properties||{};
  if(props.IsInvitationOnly)fail("Convite exclusivo ainda não é validado pela inscrição nesta versão.");
  const ids=(v:any)=>{if(v===undefined)return [];if(!Array.isArray(v)||v.length>200||v.some(x=>!/^\d{1,24}$/.test(String(x))))fail("Lista de IDs inválida.");return [...new Set(v.map(String))] as string[];};
  const prizes=raw.Prizes??[];if(!Array.isArray(prizes)||prizes.length>100)fail("Prêmios: lista inválida.");
  const seen=new Set<number>();
  const rewards=prizes.map((p:any)=>{const position=integer(p.position,"Colocação",1,max/party);if(seen.has(position))fail("Colocação duplicada.");seen.add(position);return {position,amount:integer(p.amount,"Prêmio virtual",0,1000000)};});
  const stream=Array.isArray(props.StreamURL)?props.StreamURL[0]:props.StreamURL;
  return {CurrentInvites:0,MaxInvites:max,MinPlayersPerMatch:min,MaxPlayersPerMatch:maxMatch,
    TournamentId:Date.now().toString(),TournamentName:name,TournamentImage:url(raw.TournamentImage,"Imagem"),TournamentColor:color,
    StartTime:start,SignupStart:signup,EntryFee:fee,PrizepoolId:GeneratePrizepoolId().toString(),PartySize:party,
    Status:+signup>+now?0:1,TournamentType:type,Phases:phases,Region:region,RoundCount:phases[0].RoundCount,CurrentPhaseId:0,
    Properties:{DisabledEmotes:normalizeEmotes(props.DisabledEmotes??[]),IsInvitationOnly:false,InvitedIds:[],AdminIds:ids(props.AdminIds),StreamURL:url(stream,"Transmissão")},
    Prizes:rewards,Winners:[]};
}
