export interface RuntimeConfig { port:number; host:string; uri:string; tls:boolean|undefined; selectionTimeout:number; shutdownTimeout:number }
function int(env:NodeJS.ProcessEnv,key:string,fallback:number,min:number,max:number):number {
 const raw=env[key]; if(raw===undefined)return fallback;
 if(!/^\d+$/.test(raw))throw new Error(key+" must be an integer");
 const n=Number(raw); if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error(key+" out of range");return n;
}
export function readRuntimeConfig(env:NodeJS.ProcessEnv=process.env):RuntimeConfig {
 const uri=env.DATABASE_URI?.trim();if(!uri||!/^mongodb(?:\+srv)?:\/\//.test(uri))throw new Error("DATABASE_URI missing or invalid");
 const host=env.BIND_HOST?.trim()??"127.0.0.1";if(!host||/[\s/]/.test(host))throw new Error("BIND_HOST invalid");
 const raw=env.MONGO_TLS;if(raw!==undefined&&raw!=="true"&&raw!=="false")throw new Error("MONGO_TLS must be true or false");
 return {port:int(env,"PORT",80,1,65535),host,uri,tls:raw===undefined?undefined:raw==="true",selectionTimeout:int(env,"MONGO_SELECTION_TIMEOUT_MS",5000,1000,60000),shutdownTimeout:int(env,"SHUTDOWN_TIMEOUT_MS",15000,1000,120000)};
}
