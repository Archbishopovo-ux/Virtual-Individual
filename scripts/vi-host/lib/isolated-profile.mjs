import fs from 'node:fs';
import path from 'node:path';
export function writeStockWebProfile(home,{disableTitleLlm=true,profile='web'}={}){
 if(typeof profile!=='string'||!/^[a-z0-9][a-z0-9-]*$/iu.test(profile))throw Error('PROFILE_NAME_INVALID');
 const dir=path.join(home,'profiles',profile);fs.mkdirSync(dir,{recursive:true});
 const bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'];
 fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'dsh-profile-'+profile,private:true,dependencies:{},dsh:{profile:{bundles}}},null,2));
 fs.writeFileSync(path.join(dir,'cordis.yml'),'# dsh profile root\n[]\n');
 fs.writeFileSync(path.join(dir,'pnpm-workspace.yaml'),'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n');
 fs.writeFileSync(path.join(dir,'cordis.patch.yml'),stockPatch(disableTitleLlm));return {dir,bundles,profile};
}
function stockPatch(disableTitleLlm) {
  return disableTitleLlm
    ? '# isolated profile: keep exactly one generation per prompt\n- id: session-title-llm\n  disabled: true\n'
    : '# isolated profile\n[]\n';
}

