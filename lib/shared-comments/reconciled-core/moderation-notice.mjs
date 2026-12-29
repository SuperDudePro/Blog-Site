import {randomBytes} from 'node:crypto';

// Resend retains idempotency keys for 24 hours:
// https://resend.com/changelog/idempotency-keys
// Retry within a shorter, conservative window. Never resend an ambiguous
// older wave automatically, and never disclose record, reader or report data.
export const NOTICE_STEP = String.raw`
local op,kind=ARGV[1],ARGV[2]
local now=tonumber(ARGV[3])
local attempt=ARGV[4]
local token=ARGV[5]
if (kind~='pending' and kind~='reported') or not now or now<0 or
  type(attempt)~='string' or #attempt~=32 or not string.match(attempt,'^[a-f0-9]+$') then return 'invalid' end
local raw=redis.call('HGET',KEYS[1],kind)
if not raw or raw=='' then return 'empty' end
local good,w=pcall(cjson.decode,raw)
if not good or type(w)~='table' or type(w.token)~='string' or #w.token~=32 or
  not string.match(w.token,'^[a-f0-9]+$') or type(w.at)~='number' or
  type(w.first)~='number' or type(w.lease)~='number' or type(w.attempt)~='string' or
  w.at<0 or w.first<0 or w.lease<0 or (w.first~=0 and w.first<w.at) then return 'invalid' end
if op=='claim' then
  if redis.call('ZCARD',KEYS[2])==0 then
    if w.lease>now then return 'busy' end
    redis.call('HSET',KEYS[1],kind..':receipt',cjson.encode({token=w.token,at=now,status='cleared'}))
    redis.call('HSET',KEYS[1],kind,'')
    return 'cleared'
  end
  if w.first~=0 and (now<w.first or now-w.first>=72000000) then return 'expired' end
  if w.lease>now then return 'busy' end
  if w.first==0 then w.first=now end
  w.lease=now+30000
  w.attempt=attempt
  redis.call('HSET',KEYS[1],kind,cjson.encode(w))
  return w.token
end
if op=='ack' then
  if w.token~=token or w.attempt~=attempt then return 'stale' end
  redis.call('HSET',KEYS[1],kind..':receipt',cjson.encode({token=w.token,at=now,status='accepted'}))
  redis.call('HSET',KEYS[1],kind,'')
  return 'accepted'
end
-- On failure retain the lease and exact token. A later request retries with
-- provider idempotency; no blind replay after the provider window expires.
return 'invalid'
`;

const SITES=Object.freeze({ood:'Our Old Dad',le:'LifeEducation'});
const OWNER='will@superdudepro.com';
const HEX=/^[a-f0-9]{32}$/;
export function createModerationNotice({site,run,apiKey,from,to,fetchImpl=globalThis.fetch,now=Date.now,
  newAttempt=()=>randomBytes(16).toString('hex'),log=()=>{}}){
  if (!Object.hasOwn(SITES,site) || typeof run!=='function' || typeof fetchImpl!=='function' ||
      typeof now!=='function' || typeof newAttempt!=='function' || typeof log!=='function' ||
      typeof apiKey!=='string' || !apiKey || /[\s\x00-\x1f\x7f]/.test(apiKey) || to!==OWNER ||
      typeof from!=='string' || !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(from)) throw new TypeError('Invalid notice binding');
  const base='comments:v1:{'+site+'}:';
  const note=code=>{try{log(code)}catch{}};
  return async function notice(kind){
    if(kind!=='pending'&&kind!=='reported') throw new TypeError('Invalid notice kind');
    const key=[base+'moderation-notices',base+kind];
    const attempt=newAttempt();
    if(!HEX.test(attempt)) throw new TypeError('Invalid notice attempt');
    try {
      const token=await run(NOTICE_STEP,key,['claim',kind,String(now()),attempt,'']);
      if(['empty','busy','cleared'].includes(token))return token;
      if(token==='expired'){note('comments_moderation_notice_needs_reconciliation');return token;}
      if(typeof token!=='string'||!HEX.test(token))throw new Error('Invalid outbox response');
      const response=await fetchImpl('https://api.resend.com/emails',{
        method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(1500),
        headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','Idempotency-Key':'comments/'+site+'/'+kind+'/'+token},
        body:JSON.stringify({from,to:[OWNER],subject:'Comments need moderation — '+SITES[site],
          text:'A '+(kind==='pending'?'new comment or reply awaits approval.':'comment has been reported.')+
            '\\n\\nReview the current queue in Wilbert HQ: https://wilberthq.com/comments-moderation.html'})
      });
      if(!response.ok)throw new Error('Notice mail unavailable');
      const receipt=await response.json();
      if(!receipt||typeof receipt.id!=='string'||!receipt.id)throw new Error('Notice mail unavailable');
      const ack=await run(NOTICE_STEP,key,['ack',kind,String(now()),attempt,token]);
      if(ack!=='accepted')throw new Error('Notice receipt uncertain');
      return ack;
    } catch {
      note('comments_moderation_notice_deferred');
      return 'deferred';
    }
  };
}
