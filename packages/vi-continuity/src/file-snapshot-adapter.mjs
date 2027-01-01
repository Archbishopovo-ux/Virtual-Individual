import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const key = text => typeof text === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(text)
  && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(text) && !/[. ]$/.test(text);
const fail = reason => ({ok:false, reason});

/** Real-byte adapter for a closed, explicitly enumerated domain. The owner must
 * stop its writers, supply the barrier, and attest exact post-write hashes through
 * ownedChanges(). Never infer ownership from a filename, mtime, or runId field.
 * Raw preimages and test bytes stay in snapshotRoot; only the active namespace is
 * reset. Append-only stores require exclusive owner maintenance and preserved raw
 * evidence; this adapter is not a concurrent ledger merge algorithm.
 */
export function createFileSnapshotAdapter({name,kind,root,files:declaredFiles=[],baselineFiles=null,enumerate=null,snapshotRoot,runId,
  quiesce,ownedChanges,verifyBinding,readOnly=false,maxBytes=67108864} = {}) {
  if (!key(name)||!key(runId)||!path.isAbsolute(root??'')||!path.isAbsolute(snapshotRoot??'')
      ||!Array.isArray(declaredFiles)||new Set(declaredFiles).size!==declaredFiles.length
      ||typeof quiesce!=='function'||typeof ownedChanges!=='function'||typeof verifyBinding!=='function') {
    throw Error('FILE_SNAPSHOT_CONFIG');
  }
  const base=fs.realpathSync(root);
  const files=[...new Set(baselineFiles??[...declaredFiles,...(enumerate?enumerate():[])])];
  fs.mkdirSync(snapshotRoot,{recursive:true});
  const evidenceRoot=fs.realpathSync(snapshotRoot);
  const within=(a,b)=>{const rel=path.relative(a,b);return !rel||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
  if(within(base,evidenceRoot)||within(evidenceRoot,base))throw Error('FILE_SNAPSHOT_OVERLAP');
  const evidence=path.resolve(evidenceRoot,runId,name);
  if(!within(evidenceRoot,evidence))throw Error('FILE_SNAPSHOT_PATH');
  const at=relative=>{
    if (typeof relative!=='string'||!relative||path.isAbsolute(relative)
        ||relative.split(/[\\/]/).some(x=>!x||x==='..'||x==='.'||/[. ]$/.test(x)
          ||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x))||relative.includes(':')) throw Error('FILE_SNAPSHOT_PATH');
    const filename=path.resolve(base,relative), rel=path.relative(base,filename);
    if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('FILE_SNAPSHOT_PATH');
    // No junctions or symlinks are traversed, including parent directories.
    let cursor=base;
    for(const segment of rel.split(path.sep)){
      cursor=path.join(cursor,segment);
      try{if(fs.lstatSync(cursor).isSymbolicLink())throw Error('FILE_SNAPSHOT_LINK');}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    return filename;
  };
  const identities=new Set(),aliases=new Set();
  for(const relative of files){
    const filename=at(relative),alias=process.platform==='win32'?filename.toLowerCase():filename;
    if(aliases.has(alias))throw Error('FILE_SNAPSHOT_ALIAS');aliases.add(alias);
    try{
      const stat=fs.statSync(filename),identity=String(stat.dev)+':'+String(stat.ino);
      if(stat.nlink>1||identities.has(identity))throw Error('FILE_SNAPSHOT_ALIAS');
      identities.add(identity);
    }catch(error){if(error.code!=='ENOENT')throw error;}
  }
  const read=relative=>{
    const filename=at(relative);
    try{
      const stat=fs.statSync(filename);
      if(!stat.isFile()||stat.size>maxBytes)throw Error('FILE_SNAPSHOT_SIZE');
      if(stat.nlink>1)throw Error('FILE_SNAPSHOT_ALIAS');
      const bytes=fs.readFileSync(filename);
      if(bytes.length>maxBytes)throw Error('FILE_SNAPSHOT_SIZE');
      return {bytes,hash:sha(bytes)};
    }catch(error){if(error.code==='ENOENT')return {bytes:null,hash:null};throw error;}
  };
  const currentFiles=()=>[...new Set([...files,...(enumerate?enumerate():[])])].sort();
  const watermark=()=>Object.fromEntries(currentFiles().map(f=>[f,read(f).hash]));
  const save=(dir,label,bytes)=>{
    if(bytes===null)return null;
    fs.mkdirSync(dir,{recursive:true});
    const filename=path.join(dir,label+'.bin');
    fs.writeFileSync(filename,bytes,{flag:'wx'});
    return filename;
  };
  function replace(relative,bytes,expected){
    if(read(relative).hash!==expected)throw Error('FILE_RESTORE_CAS_CONFLICT');
    const filename=at(relative);
    if(bytes===null){
      if(expected!==null){
        // Keep the removed test file as evidence, including across interruption.
        const quarantine=path.join(evidence,'removed');fs.mkdirSync(quarantine,{recursive:true});
        fs.renameSync(filename,path.join(quarantine,randomUUID()+'.bin'));
      }
      return;
    }
    fs.mkdirSync(path.dirname(filename),{recursive:true});
    const temp=filename+'.restore-'+randomUUID();
    try{
      fs.writeFileSync(temp,bytes,{flag:'wx'});
      if(read(relative).hash!==expected)throw Error('FILE_RESTORE_CAS_CONFLICT');
      fs.renameSync(temp,filename);
    }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  }
  return {
    name,kind,version:'real-files/1',quiesce,watermark,
    snapshot(){
      const items=files.map((relative,i)=>{
        const current=read(relative), ref=save(path.join(evidence,'baseline'),String(i),current.bytes);
        return {relative,sha256:current.hash,ref};
      });
      return {schema:'vi-file-snapshot/1',runId,name,root:base,items};
    },
    restore(){return fail('FILE_RESTORE_REQUIRES_PREPARE');},
    async prepareRestore({runId:requested,domain,allowNaturalWrites,code,identityBinding}){
      if(requested!==runId||domain?.snapshot?.runId!==runId||domain.snapshot.name!==name
          ||domain.snapshot.root!==base)return fail('FILE_MANIFEST_BINDING');
      if(allowNaturalWrites)return fail('NATURAL_MERGE_UNSUPPORTED');
      if((await verifyBinding({code,identityBinding}))!==true)return fail('FILE_RUNTIME_BINDING_CHANGED');
      const items=domain.snapshot.items;
      if(!Array.isArray(items)||items.length!==files.length||new Set(items.map(i=>i.relative)).size!==files.length
          ||items.some(i=>!files.includes(i.relative)))return fail('FILE_MANIFEST_COVERAGE');
      const ownership=await ownedChanges({runId});
      if(ownership?.runId!==runId||!ownership.files||typeof ownership.files!=='object')return fail('FILE_OWNERSHIP_REQUIRED');
      const changes=[];
      // An explicit complete census can also prove absence at baseline. New
      // files still require a trusted, exact post-write digest; unknown additions
      // are natural-write conflicts and never disappear through a reset.
      const additions=enumerate?currentFiles().filter(f=>!files.includes(f)).map(relative=>({relative,sha256:null,ref:null,added:true})):[];
      for(const item of [...items,...additions]){
        if(!item.added&&domain.before?.[item.relative]!==item.sha256)return fail('FILE_SNAPSHOT_HASH');
        let bytes=null;
        if(item.sha256!==null){
          const expected=path.join(evidence,'baseline',String(files.indexOf(item.relative))+'.bin');
          if(item.ref!==expected)return fail('FILE_SNAPSHOT_REF');
          bytes=fs.readFileSync(expected);
          if(sha(bytes)!==item.sha256)return fail('FILE_SNAPSHOT_HASH');
        }else if(item.ref!==null)return fail('FILE_SNAPSHOT_REF');
        const current=read(item.relative);
        if(current.hash===item.sha256)continue;
        if(readOnly)return fail('FILE_READONLY_DOMAIN_CHANGED');
        if(!Object.hasOwn(ownership.files,item.relative)||ownership.files[item.relative]!==current.hash)return fail('NATURAL_WRITE_CONFLICT');
        const ref=save(path.join(evidence,'before-restore',randomUUID()),'current',current.bytes);
        changes.push({relative:item.relative,before:current,bytes,hash:item.sha256,ref});
      }
      const applied=[];
      return {ok:true,recovery:{name,root:base,runId,changes:changes.map(c=>({relative:c.relative,before:c.before.hash,after:c.hash,preimage:c.ref,
          baseline:items.find(i=>i.relative===c.relative)?.ref??null}))},
        commit(){
          // All CAS checks precede the first write. A later filesystem failure is
          // compensated using the preimages, with evidence retained for recovery.
          for(const c of changes)if(read(c.relative).hash!==c.before.hash)return fail('FILE_RESTORE_CAS_CONFLICT');
          for(const c of changes){replace(c.relative,c.bytes,c.before.hash);applied.push(c);}
          return {ok:true};
        },
        rollback(){
          for(const c of applied.toReversed())replace(c.relative,c.before.bytes,c.hash);
          return {ok:true};
        },
        verify(){return {ok:changes.every(c=>read(c.relative).hash===c.hash)
          &&(!enumerate||enumerate().every(f=>files.includes(f)))};},
      };
    },
  };
}
