export class SerialWorker {
 private timer:ReturnType<typeof setTimeout>|undefined;
 private active:Promise<void>|undefined;
 private running=false;
 constructor(private readonly label:string,private readonly task:()=>Promise<void>,private readonly period:number,private readonly ready:()=>boolean=()=>true){}
 start(immediate=true):void {
  if(this.running||this.active)return;this.running=true;this.schedule(immediate?0:this.period);
 }
 private schedule(delay:number):void {
  if(!this.running)return;
  this.timer=setTimeout(()=>{this.timer=undefined;const p=this.tick();this.active=p;
    void p.finally(()=>{if(this.active===p)this.active=undefined;this.schedule(this.period);});
  },delay);
 }
 private async tick():Promise<void>{try{if(this.ready())await this.task();}catch(e){console.error("[worker:"+this.label+"]",e instanceof Error?e.name:"Error");}}
 async stop():Promise<void>{this.running=false;if(this.timer){clearTimeout(this.timer);this.timer=undefined;}if(this.active)await this.active;}
}
