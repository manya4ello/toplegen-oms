import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {getServerApiUrl} from './api';
import {legacyMutationPost} from './legacy-mutation-transport';
jest.mock('./api',()=>({getServerApiUrl:jest.fn()}));
it('actual HTTP body stall aborts within the same single attempt for both legacy routes',async()=>{
 let count=0;const server=createServer((req,res)=>{count++;req.resume();res.writeHead(200,{'content-type':'application/json'});res.write('{');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));jest.mocked(getServerApiUrl).mockReturnValue('http://127.0.0.1:'+(server.address() as AddressInfo).port);
 const timeout=AbortSignal.timeout.bind(AbortSignal);const spy=jest.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{expect(ms).toBe(15000);return timeout(100)});
 try{for(const path of ['/pii-erasure/jobs/synthetic/execute','/supplier-offers/synthetic/status'])await expect(legacyMutationPost(path,'synthetic',{})).rejects.toThrow();expect(count).toBe(2);}finally{spy.mockRestore();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
});