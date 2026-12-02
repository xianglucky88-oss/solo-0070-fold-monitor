import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const dist=fileURLToPath(new URL('../dist',import.meta.url));
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
export function staticServer() {
  return createServer(async (request,response)=>{
    if (!['GET','HEAD'].includes(request.method)) {
      response.writeHead(405,{Allow:'GET, HEAD'}).end();
      return;
    }
    try {
      const pathname=decodeURIComponent(new URL(request.url,'http://localhost').pathname);
      const file=resolve(dist,pathname==='/'?'index.html':`.${pathname}`);
      const type=types[extname(file)];
      if (!file.startsWith(dist+sep)||!type) throw Error('unknown resource');
      const info=await stat(file);
      if (!info.isFile()) throw Error('unknown resource');
      response.writeHead(200,{'Content-Type':type,'Content-Length':info.size,'X-Content-Type-Options':'nosniff'});
      if(request.method==='HEAD') response.end();
      else createReadStream(file).on('error',()=>response.destroy()).pipe(response);
    } catch {
      response.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}).end('页面或资源不存在。');
    }
  });
}
