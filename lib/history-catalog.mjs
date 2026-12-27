import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {cleanPath} from './core.mjs';
import {connectionFailure} from './connection-health.mjs';

function entriesFor(host, entries){
  const unique=new Map();
  for(const e of entries){
    if(!e?.sessionId)continue;
    const provider=e.provider==='antigravity'?'agy':e.provider;
    const key=Buffer.from(JSON.stringify([host.id,provider,e.sessionId])).toString('base64url');
    const item={...e,provider,hostId:host.id,cwd:cleanPath(e.cwd),key};
    if(!unique.has(key)||unique.get(key).updatedAt<item.updatedAt)unique.set(key,item);
  }
  return [...unique.values()];
}

// Only cache history metadata for an exact SSH configuration, never a transcript
// or the live state of other terminal processes.
function cacheFile(directory,host){
  if(!directory||host.kind!=='ssh')return null;
  const digest=createHash('sha256').update(JSON.stringify(host)).digest('hex');
  return path.join(directory,'history-'+digest+'.json');
}

export class HistoryCatalog {
  constructor({read,directory,now=Date.now,autoInterval=30000,parallel=2}){
    this.read=read;this.directory=directory;this.now=now;this.autoInterval=autoInterval;
    this.parallel=parallel;this.active=0;this.queue=[];this.items=new Map();
  }
  slot(host){
    let slot=this.items.get(host.id);
    if(slot?.host===host)return slot;
    slot={host,entries:[],errors:[],updatedAt:null,finished:null,stale:false,scanning:false,file:cacheFile(this.directory,host)};
    this.items.set(host.id,slot);
    if(slot.file){
      try{
        const saved=JSON.parse(fs.readFileSync(slot.file,'utf8'));
        if(saved.version===1&&Array.isArray(saved.entries)&&Number.isFinite(Date.parse(saved.updatedAt))){
          slot.entries=entriesFor(host,saved.entries);
          slot.updatedAt=saved.updatedAt;slot.stale=true;
        }
      }catch{} // A missing or unreadable cache never blocks a fresh scan.
    }
    return slot;
  }
  save(slot){
    if(!slot.file)return;
    try{
      fs.mkdirSync(this.directory,{recursive:true});
      const entries=slot.entries.map(({provider,sessionId,path,cwd,title,model,updatedAt})=>({provider,sessionId,path,cwd,title,model,updatedAt}));
      const tmp=slot.file+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify({version:1,updatedAt:slot.updatedAt,entries}),{mode:0o600});
      fs.renameSync(tmp,slot.file);
    }catch{} // The in-memory catalog is still valid.
  }
  status(host){
    const s=this.slot(host);
    return {scanning:s.scanning,historyCount:s.entries.length,historyError:s.errors,historyUpdatedAt:s.updatedAt,historyStale:s.stale};
  }
  values(){return this.items.values();}
  scan(host,{auto=false}={}){
    const s=this.slot(host);
    if(s.scanning)return true;
    if(auto&&s.finished!==null&&this.now()-s.finished<this.autoInterval)return false;
    s.scanning=true;
    this.queue.push(s);this.drain();
    return true;
  }
  drain(){
    while(this.active<this.parallel&&this.queue.length){
      const slot=this.queue.shift();
      if(this.items.get(slot.host.id)!==slot)continue;
      this.active++;
      void this.run(slot).finally(()=>{this.active--;this.drain();});
    }
  }
  async run(slot){
    try{
      const result=await this.read(slot.host);
      if(this.items.get(slot.host.id)!==slot)return;
      if(!Array.isArray(result?.entries))throw new Error('invalid history');
      const entries=entriesFor(slot.host,result.entries);
      const partial=!!result.errors?.length;
      if(partial){
        // A provider read error must not make its previously indexed rows disappear.
        const fresh=new Set(entries.map(e=>e.key));
        entries.push(...slot.entries.filter(e=>!fresh.has(e.key)).map(({externalTerminal,externalLock,...e})=>e));
      }
      slot.entries=entries;
      slot.stale=partial;
      slot.errors=partial?['部分会话暂时无法读取，已保留上次记录。']:[];
      if(!partial){
        slot.updatedAt=new Date(this.now()).toISOString();
        this.save(slot);
      }
    }catch(error){
      const failure=connectionFailure(error.message);
      slot.stale=true;
      slot.errors=[failure.kind==='connection'?'历史同步失败，请检查连接和主机上的 Python 环境。':failure.message];
      slot.entries=slot.entries.map(({externalTerminal,externalLock,...e})=>e);
    }finally{
      slot.scanning=false;slot.finished=this.now();
    }
  }
}
