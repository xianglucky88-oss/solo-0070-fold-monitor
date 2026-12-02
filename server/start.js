import {staticServer} from './static.js';
const port=Number(process.env.PORT ?? 8070);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('端口需为 1–65535 的整数。');
const host=process.env.HOST ?? '127.0.0.1';
staticServer().listen(port,host,()=>console.log(`折声监听台 http://${host}:${port}`));
