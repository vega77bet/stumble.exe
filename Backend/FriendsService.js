'use strict';
const queues=new Map();
async function lock(key,fn){const p=(queues.get(key)||Promise.resolve()).catch(()=>{}).then(fn);queues.set(key,p);try{return await p}finally{if(queues.get(key)===p)queues.delete(key)}}
const has=(u,k,v)=>Array.isArray(u[k])&&u[k].includes(v);
const safeProfile=u=>({...u.userProfile,userId:u.id,userName:u.username,isOnline:!!u.lastSeenAt&&Date.now()-+new Date(u.lastSeenAt)<90000,lastSeenDate:new Date(u.lastSeenAt||u.lastLogin||0).toISOString()});
function createFriendsController(getUsers){
 const err=(res,status,Message)=>res.status(status).json({ResultCode:-1,Message});
 async function actor(req){const u=req.user;if(!u||typeof u.stumbleId!=='string')return null;return getUsers().findOne({stumbleId:u.stumbleId,isBanned:{$ne:true}})}
 async function touch(u){const now=new Date();await getUsers().updateOne({stumbleId:u.stumbleId,$or:[{lastSeenAt:{$exists:false}},{lastSeenAt:{$lt:new Date(+now-30000)}}]},{$set:{lastSeenAt:now}})}
 function action(kind){return async(req,res)=>{try{
  const u=await actor(req);if(!u)return err(res,401,'Authentication required');
  const id=String(kind==='remove'?req.params.UserId:req.body?.UserId??'');if(!/^\d{1,15}$/.test(id)||Number(id)<=0)return err(res,400,'Invalid UserId');
  const target=await getUsers().findOne({id:Number(id),isBanned:{$ne:true}});if(!target)return err(res,404,'User not found');
  if(target.stumbleId===u.stumbleId)return err(res,400,'Cannot target self');
  const a=u.stumbleId,b=target.stumbleId;
  return await lock(JSON.stringify([a,b].sort()),async()=>{
   const users=getUsers(),[x,y]=await Promise.all([users.findOne({stumbleId:a,isBanned:{$ne:true}}),users.findOne({stumbleId:b,isBanned:{$ne:true}})]);
   if(!x||!y)return err(res,404,'User not found');
   const friends=has(x,'friends',b)&&has(y,'friends',a),sent=has(x,'sentFriendRequests',b),received=has(x,'receivedFriendRequests',b),incoming=received&&has(y,'sentFriendRequests',a);
   const pull={friends:1,sentFriendRequests:1,receivedFriendRequests:1};
   const clear=(v,includeFriends=false)=>Object.fromEntries(Object.keys(pull).filter(k=>includeFriends||k!=='friends').map(k=>[k,v]));
   let xu,yu;
   if(kind==='request'){
    if(friends||incoming)return err(res,409,friends?'Already friends':'Incoming request exists');
    if(has(x,'friends',b)||has(y,'friends',a))return err(res,409,'Friendship requires reconciliation');
    xu={$addToSet:{sentFriendRequests:b}};yu={$addToSet:{receivedFriendRequests:a}};
   }else if(kind==='accept'){
    // Accept only an incoming request; a completed retry is harmless.
    if(!incoming&&!friends)return err(res,404,'No friend request found');
    xu={$pull:clear(b),$addToSet:{friends:b}};yu={$pull:clear(a),$addToSet:{friends:a}};
   }else if(kind==='reject'){
    if(friends)return err(res,409,'Already friends');
    if(!received&&!has(y,'sentFriendRequests',a))return err(res,404,'No friend request found');
    xu={$pull:{receivedFriendRequests:b}};yu={$pull:{sentFriendRequests:a}};
   }else if(kind==='cancel'){
    if(friends)return err(res,409,'Already friends');
    if(!sent&&!has(y,'receivedFriendRequests',a))return err(res,404,'No friend request found');
    xu={$pull:{sentFriendRequests:b}};yu={$pull:{receivedFriendRequests:a}};
   }else{
    if(!has(x,'friends',b)&&!has(y,'friends',a))return err(res,404,'Not friends');
    xu={$pull:clear(b,true)};yu={$pull:clear(a,true)};
   }
   const w=await users.bulkWrite([{updateOne:{filter:{stumbleId:a},update:xu}},{updateOne:{filter:{stumbleId:b},update:yu}}],{ordered:true});
   if(w.matchedCount!==2)throw Error('Friendship update incomplete');
   await touch(x);const fresh=await users.findOne({stumbleId:a});return res.json({ResultCode:1,User:safeProfile(fresh)});
  });
 }catch(e){console.error('[friends]',kind,e.name);return err(res,500,'Internal server error')}}}
 async function list(req,res,pending){try{const u=await actor(req);if(!u)return err(res,401,'Authentication required');await touch(u);
 const ids=pending?u.receivedFriendRequests:u.friends;
 const rows=await getUsers().find({stumbleId:{$in:Array.isArray(ids)?ids:[]},[pending?'sentFriendRequests':'friends']:u.stumbleId,isBanned:{$ne:true}}).limit(500).toArray();
 return res.json(rows.map(safeProfile));}catch(e){return err(res,500,'Internal server error')}}
 return {add:action('accept'),accept:action('accept'),request:action('request'),reject:action('reject'),cancel:action('cancel'),remove:action('remove'),list:(req,res)=>list(req,res,false),pending:(req,res)=>list(req,res,true),search:async(req,res)=>{try{const u=await actor(req);if(!u)return err(res,401,'Authentication required');const name=req.body?.UserName;if(typeof name!=='string'||name.trim().length<3||name.length>64)return err(res,400,'Invalid UserName');const escaped=name.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const x=await getUsers().findOne({username:{$regex:escaped,$options:'i'},stumbleId:{$ne:u.stumbleId},isBanned:{$ne:true}});if(!x)return err(res,404,'User not found');return res.json({ResultCode:1,User:safeProfile(x)});}catch(e){return err(res,500,'Internal server error')}}};
}
module.exports={createFriendsController};
