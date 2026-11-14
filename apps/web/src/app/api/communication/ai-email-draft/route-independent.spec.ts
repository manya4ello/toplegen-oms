jest.mock('server-only',()=>({}),{virtual:true});
jest.mock('@/lib/session',()=>({getSessionToken:jest.fn().mockResolvedValue('synthetic-session')}));
jest.mock('@/lib/api',()=>({getServerApiUrl:()=> 'http://127.0.0.1:4000'}));
import {POST} from './route';
import {getSessionToken} from '@/lib/session';
const oldFetch=global.fetch;
const previous={app:process.env.APP_URL,proof:process.env.AUTH_CLIENT_IP_SECRET};
const request=(origin='https://review.example.test',extra:Record<string,string>={})=>new Request('http://internal/api/communication/ai-email-draft',{method:'POST',headers:{origin,'content-type':'application/json',...extra},body:'{}'});
afterEach(()=>{global.fetch=oldFetch;jest.restoreAllMocks();(getSessionToken as jest.Mock).mockResolvedValue('synthetic-session');if(previous.app===undefined)delete process.env.APP_URL;else process.env.APP_URL=previous.app;if(previous.proof===undefined)delete process.env.AUTH_CLIENT_IP_SECRET;else process.env.AUTH_CLIENT_IP_SECRET=previous.proof});
it('actual trusted origin rejects foreign and missing session, accepts asserted proxy origin',async()=>{
 process.env.APP_URL='https://review.example.test';process.env.AUTH_CLIENT_IP_SECRET='a'.repeat(64);const fetcher=jest.fn().mockResolvedValue(new Response('{}'));global.fetch=fetcher;
 (getSessionToken as jest.Mock).mockResolvedValueOnce(null);expect((await POST(request())).status).toBe(401);expect((await POST(request('https://foreign.test'))).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();
 expect((await POST(request('https://portal.review.example.test',{'x-auth-client-proof':'a'.repeat(64),'x-auth-client-ip':'127.0.0.1','x-forwarded-host':'portal.review.example.test','x-forwarded-proto':'https','sec-fetch-site':'same-origin'}))).status).toBe(200);expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each(['headers','body'])('single deadline covers %s and never retries',async phase=>{
 process.env.APP_URL='https://review.example.test';const controller=new AbortController();const timeout=jest.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);
 const wait=()=>new Promise((_resolve,reject)=>{entered();controller.signal.addEventListener('abort',()=>reject(Error('synthetic timeout')),{once:true})});
 const fetcher=jest.fn((_url,options)=>{expect(options.signal).toBe(controller.signal);return phase==='headers'?wait():Promise.resolve({status:200,json:wait})});global.fetch=fetcher as any;
 const result=POST(request());await started;controller.abort();const response=await result;expect(response.status).toBe(502);expect(await response.json()).toMatchObject({code:'OUTCOME_UNKNOWN'});expect(timeout).toHaveBeenCalledWith(35000);expect(fetcher).toHaveBeenCalledTimes(1);
});