import {cp, mkdir, readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

const assets=['index.html','theme.css','audio','web'];
async function syntax(directory) {
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const path=`${directory}/${entry.name}`;
    if(entry.isDirectory()) await syntax(path);
    else if(entry.name.endsWith('.js')) execFileSync(process.execPath,['--check',path],{stdio:'inherit'});
  }
}
for(const directory of ['audio','web','server'])await syntax(directory);
await mkdir('dist',{recursive:true});
for(const asset of assets)await cp(asset,`dist/${asset}`,{recursive:true});
console.log('已构建 dist/');
