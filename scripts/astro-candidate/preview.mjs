import {makeServer} from './server.mjs';
const port=Number(process.env.PORT||4321);
const server=makeServer();
server.listen(port,'127.0.0.1',()=>console.log('Isolated static preview http://127.0.0.1:'+port+' — API disabled, no deployment'));
