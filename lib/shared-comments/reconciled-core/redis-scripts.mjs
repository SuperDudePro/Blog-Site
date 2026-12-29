// Redis 7-compatible Lua. Every key for a request has the same cluster hash tag.
export const GATE = String.raw`
local function take(k,limit,seconds)
  local n=redis.call('INCR',k)
  if n==1 then redis.call('EXPIRE',k,seconds) end
  return n<=limit
end
if not take(KEYS[1],tonumber(ARGV[1]),60) then return 0 end
if not take(KEYS[2],tonumber(ARGV[2]),60) then return 0 end
return 1
`

export const CANCEL = String.raw`
if redis.call('GET',KEYS[1])==ARGV[1] then
  return redis.call('DEL',KEYS[1])
end
return 0
`

export const COMMENTS = String.raw`
-- KEYS:
-- 1 session, 2 magic token, 3 IP/action rate, 4 site/action rate,
-- 5 identity/action rate, 6 idempotency, 7 records hash, 8 trees hash,
-- 9 public zset, 10 pending zset, 11 reported zset, 12 own zset,
-- 13 own reports hash, 14 owner audit list, 15 previous session,
-- 16 account; optional 17 moderation notification outbox (public writer only).
-- ARGV[1]: normalized server-built JSON. Never contains email, raw IP,
-- raw bearer token, raw session cookie or CSRF secret.
local x=cjson.decode(ARGV[1])
local a=x.action
local K=KEYS
-- Explicit false on these three nullable wire fields works even on Lua
-- engines where cjson.null is nil and would silently omit object members.
-- The JS adapter maps only this sentinel (or legacy JSON null) to public null.
local NO_VALUE=false
local function ok(t)
  t=t or {}
  t.ok=true
  return cjson.encode(t)
end
local function err(code)
  return cjson.encode({ok=false,code=code})
end
local function take(k,limit,seconds)
  local n=redis.call('INCR',k)
  if n==1 then redis.call('EXPIRE',k,seconds) end
  return n<=limit
end
local function get(id)
  local v=redis.call('HGET',K[7],id)
  if not v then return nil end
  return cjson.decode(v)
end
local function put(r)
  redis.call('HSET',K[7],r.id,cjson.encode(r))
end
local function checktype(i,t)
  local reply=redis.call('TYPE',K[i])
  local v
  if type(reply)=='table' then
    -- Redis status replies use {ok="type"}. Accept only that exact shape.
    if type(reply.ok)~='string' or next(reply)~='ok' or next(reply,'ok')~=nil then
      return false,'TYPE_RESPONSE_INVALID'
    end
    v=reply.ok
  elseif type(reply)=='string' then
    -- Some Redis-compatible Lua engines expose a bare status string.
    v=reply
  else
    return false,'TYPE_RESPONSE_INVALID'
  end
  if v=='none' or v==t then return true end
  if v=='string' or v=='list' or v=='set' or v=='zset' or v=='hash' or v=='stream' then
    return false,'TYPE_MISMATCH'
  end
  return false,'TYPE_UNRECOGNIZED'
end
-- Detect operational schema errors before modifying comment state.
local types={'string','string','string','string','string','string','hash','hash','zset','zset','zset','zset','hash','list','string','string'}
for i,t in ipairs(types) do
  local matched,detail=checktype(i,t)
  -- Diagnostics are fixed reason codes only, never keys, values or type names.
  if not matched then return cjson.encode({ok=false,code='UNAVAILABLE',detail=detail}) end
end
-- Optional public mutation outbox. The older HQ writer uses exactly the
-- original sixteen keys; qualification never queues notifications.
local noticeQueueWasEmpty=false
if x.notice==true then
  if (a~='create' and a~='report') or type(K[17])~='string' or
     type(x.noticeAt)~='number' or x.noticeAt<0 or x.noticeAt%1~=0 or
     type(x.auditId)~='string' or #x.auditId~=32 or not string.match(x.auditId,'^[a-f0-9]+$') then return err('UNAVAILABLE') end
  local matched,detail=checktype(17,'hash')
  if not matched then return cjson.encode({ok=false,code='UNAVAILABLE',detail=detail}) end
  noticeQueueWasEmpty=redis.call('ZCARD',a=='create' and K[10] or K[11])==0
end
local function queueNotice()
  if x.notice~=true then return end
  local kind=a=='create' and 'pending' or 'reported'
  -- One outstanding wave of each kind per site. This operation runs in
  -- the same Lua transaction as the committed comment/report + receipt.
  local raw=redis.call('HGET',K[17],kind)
  if raw=='' then raw=nil end
  if raw then
    -- Recover a new queue generation from an expired uncertain previous
    -- wave only if the actual prior queue was empty.
    local good,old=pcall(cjson.decode,raw)
    if noticeQueueWasEmpty and good and type(old)=='table' and type(old.first)=='number' and
      old.first>0 and x.noticeAt-old.first>=72000000 then
      redis.call('HSET',K[17],kind..':receipt',cjson.encode({token=old.token,at=x.noticeAt,status='expired'}))
      raw=nil
    end
  end
  if not raw then
    local last=redis.call('HGET',K[17],kind..':receipt')
    local good,receipt=pcall(cjson.decode,last or '{}')
    -- A sent alert covers all newly queued items until the queue empties.
    -- This prevents comment/report bursts from becoming email bursts.
    if noticeQueueWasEmpty or not good or type(receipt)~='table' or receipt.status~='accepted' then
      redis.call('HSET',K[17],kind,cjson.encode({token=x.auditId,at=x.noticeAt,first=0,lease=0,attempt=''}))
    end
  end
end
local function audit(verb,r,reason,actor)
  local event={auditId=x.auditId,at=x.at,action=verb,id=r.id,post=r.post,actor=actor,reason=reason,from=x.expected,to=r.status}
  redis.call('LPUSH',K[14],cjson.encode(event))
  redis.call('LTRIM',K[14],0,9999)
end
local function parentValue(r)
  if r.parentId=='' then return NO_VALUE end
  return r.parentId
end
local function public(r)
  return {id=r.id,parentId=parentValue(r),author=r.author,body=r.body,createdAt=r.createdAt}
end
local function own(r)
  return {id=r.id,parentId=parentValue(r),body=r.body,status=r.status,createdAt=r.createdAt}
end
local function exported(r)
  local v=own(r)
  v.post=r.post
  v.author=r.author
  v.body=r.body
  return v
end
local function visible(r)
  if not r or r.post~=x.post or r.status~='approved' then return false end
  local p=r
  local depth=0
  while p.parentId~='' do
    depth=depth+1
    if depth>2 then return false end
    p=get(p.parentId)
    if not p or p.post~=x.post or p.status~='approved' then return false end
  end
  return depth==r.depth
end
-- An approved reply under a hidden parent is not public, so its author sees hidden.
local function settled(v,r)
  x.post=r.post
  if r.status=='approved' and not visible(r) then v.status='hidden' end
  return v
end
-- Report generations distinguish a dismissed/hidden report from a later report
-- on the same comment. An epoch is random per first report, not identity-derived;
-- every own-report record retains that epoch even when its reason is not sampled.
local function validEpoch(v)
  return type(v)=='string' and #v==32 and string.match(v,'^[0-9a-f]+$')~=nil
end
local function validReportId(v)
  return type(v)=='string' and #v==64 and string.match(v,'^[0-9a-f]+$')~=nil
end
local function validCommentId(v)
  return type(v)=='string' and #v==46 and string.match(v,'^%d+%-[0-9a-f]+$')~=nil and
    v:sub(14,14)=='-'
end
local function validReason(v)
  -- Lua byte length is not JS UTF-16 code-unit length. Permit the full UTF-8
  -- representation of the already validated <=300-unit server input.
  return type(v)=='string' and #v>=1 and #v<=1200
end
local function validTime(v)
  return type(v)=='string' and #v==24 and string.match(v,'^%d%d%d%d%-%d%d%-%d%dT%d%d:%d%d:%d%d%.%d%d%dZ$')~=nil
end
local function validPost(v)
  return type(v)=='string' and #v>=1 and #v<=160 and string.match(v,'^[a-z0-9][a-z0-9_/-]*$')~=nil
end
local function exactFields(v,fields,expected)
  if type(v)~='table' then return false end
  local n=0
  for k in pairs(v) do
    if not fields[k] then return false end
    n=n+1
  end
  return n==expected
end
local function validOwnReport(v)
  if type(v)~='table' then return false end
  -- Legacy own history without an epoch can be retained/erased when its old
  -- active flags are absent; any present epoch must be valid.
  return exactFields(v,{id=true,post=true,reason=true,createdAt=true,reportId=true,epoch=true},v.epoch==nil and 5 or 6) and
    validCommentId(v.id) and validPost(v.post) and validReason(v.reason) and validTime(v.createdAt) and
    validReportId(v.reportId) and (v.epoch==nil or validEpoch(v.epoch))
end
local function validActiveFlags(f)
  if not exactFields(f,{epoch=true,count=true,items=true},3) or not validEpoch(f.epoch) or
    type(f.count)~='number' or f.count<1 or f.count%1~=0 or type(f.items)~='table' then return false end
  -- Do not trust Lua's # operator on sparse/mixed tables; prevalidate all
  -- sample items before any erase mutation because Redis Lua cannot roll back.
  local n=0
  local seen={}
  for k,item in pairs(f.items) do
    if type(k)~='number' or k<1 or k%1~=0 or k>10 or
      not exactFields(item,{id=true,reason=true,createdAt=true},3) or not validReportId(item.id) or
      not validReason(item.reason) or not validTime(item.createdAt) or seen[item.id] then return false end
    seen[item.id]=true
    n=n+1
  end
  if n>10 or n>f.count then return false end
  for i=1,n do if f.items[i]==nil then return false end end
  return true
end
local function ownReportMatchesFlags(report,flags)
  -- Report IDs are stable across generations. A sampled ID belonging to the
  -- same identity cannot legitimately point to a stale or mismatched own row.
  for _,item in ipairs(flags.items) do
    if item.id==report.reportId and (report.epoch~=flags.epoch or item.reason~=report.reason or item.createdAt~=report.createdAt) then return false end
  end
  return true
end
local function hasSampledReport(flags,reportId)
  for _,item in ipairs(flags and flags.items or {}) do
    if item.id==reportId then return true end
  end
  return false
end
local function unlist(r)
  redis.call('ZREM',K[9],r.post..':'..r.id)
  redis.call('ZREM',K[10],r.id)
  redis.call('ZREM',K[11],r.id)
  r.flags=nil
end
-- These are the immutable operands written by create and consumed during
-- tree mutation. Validate them before any writes: Redis Lua cannot roll back
-- an earlier unlist/put if a later corrupt descendant causes a runtime error.
local function validTreeRow(r,id)
  if type(r)~='table' or r.id~=id or not validCommentId(r.id) or not validPost(r.post) or
    not validCommentId(r.root) or type(r.parentId)~='string' or
    (r.depth~=0 and r.depth~=1 and r.depth~=2) or
    (r.status~='pending' and r.status~='approved' and r.status~='rejected' and r.status~='hidden' and r.status~='deleted') then return false end
  if r.depth==0 then return r.id==r.root and r.parentId=='' end
  return r.id~=r.root and validCommentId(r.parentId) and r.parentId~=r.id and
    ((r.depth==1 and r.parentId==r.root) or (r.depth==2 and r.parentId~=r.root))
end
local function treeRow(id)
  local decoded,r=pcall(get,id)
  if not decoded or not validTreeRow(r,id) then return nil end
  return r
end
-- Every comment below r, or nil when the stored tree is inconsistent.
local function descendants(r)
  if type(r)~='table' or not validTreeRow(r,r.id) then return nil end
  local found={}
  local root=r.depth==0 and r or treeRow(r.root)
  if not root or root.depth~=0 or root.post~=r.post then return nil end
  local tree=redis.call('HGET',K[8],r.root)
  if not tree then if r.depth==0 then return found else return nil end end
  local decoded,ids=pcall(cjson.decode,tree)
  if not decoded or type(ids)~='table' then return nil end
  local n=0
  local members={[root.id]=root}
  for k,id in pairs(ids) do
    if type(k)~='number' or k<1 or k%1~=0 or k>64 or not validCommentId(id) or members[id] then return nil end
    local child=treeRow(id)
    if not child or child.depth==0 or child.post~=r.post or child.root~=r.root then return nil end
    members[id]=child
    n=n+1
  end
  if not members[r.id] then return nil end
  for i=1,n do
    local child=members[ids[i]]
    if not child then return nil end
    local parent=members[child.parentId]
    if not parent or parent.depth+1~=child.depth then return nil end
    if child.id~=r.id and (r.depth==0 or child.parentId==r.id) then table.insert(found,child) end
  end
  return found
end
-- Deletion is permanent, so replies below it are hidden for good.
local function bury(r,replies)
  for _,child in ipairs(replies) do
    if child.status=='approved' or child.status=='pending' then
      unlist(child)
      child.status='hidden'
      put(child)
    end
  end
  unlist(r)
  r.status='deleted'
  r.author=''
  r.body=''
  put(r)
end
if a=='signin' then
  if not take(K[3],5,900) then return err('RATE_LIMIT') end
  if not take(K[4],200,3600) then return err('RATE_LIMIT') end
  if not take(K[5],3,3600) then return ok({issue=false}) end
  local saved=redis.call('SET',K[2],x.uid,'EX',900,'NX')
  if not saved then return err('UNAVAILABLE') end
  return ok({issue=true})
end
if a=='verify' then
  if not take(K[3],12,900) then return err('RATE_LIMIT') end
  local uid=redis.call('GET',K[2])
  if not uid or uid~=x.uid then return err('INVALID_TOKEN') end
  if not take(K[4],500,3600) then return err('RATE_LIMIT') end
  local held=redis.call('GET',K[16])
  local account=held and cjson.decode(held).account or x.account
  local user={id=uid,account=account,displayName=x.displayName}
  local saved=redis.call('SET',K[1],cjson.encode({id=uid,account=account}),'EX',604800,'NX')
  if not saved then return err('UNAVAILABLE') end
  redis.call('SET',K[16],cjson.encode({account=account,displayName=x.displayName}),'EX',604800)
  redis.call('DEL',K[2])
  if K[15]~=K[1] then redis.call('DEL',K[15]) end
  return ok({user=user})
end
local user=nil
local admin=(a=='pending' or a=='reports' or a=='approved' or a=='approve' or a=='reject' or a=='hide')
if not admin and a~='get' then
  local raw=redis.call('GET',K[1])
  local held=redis.call('GET',K[16])
  if raw and held then
    local s=cjson.decode(raw)
    local u=cjson.decode(held)
    if s.id==x.uid and s.account==u.account then user={id=s.id,account=u.account,displayName=u.displayName} end
  end
  if a=='session' then return ok({user=user or NO_VALUE}) end
  if not user then return err('AUTH') end
end
if a=='signout' then
  redis.call('DEL',K[1])
  return ok()
end
if a=='get' or a=='own' or a=='pending' or a=='reports' or a=='approved' then
  local k=K[9]
  local prefix=''
  if a~='pending' and a~='reports' then prefix=x.post..':' end
  if a=='own' then k=K[12] end
  if a=='pending' then k=K[10] end
  if a=='reports' then k=K[11] end
  local lo='['..prefix
  if x.after~='' then lo='('..prefix..x.after end
  local hi='['..prefix..'~'
  local ids=redis.call('ZRANGEBYLEX',k,lo,hi,'LIMIT',0,x.limit+1)
  local rows={}
  local last=''
  for i=1,math.min(#ids,x.limit) do
    local id=string.sub(ids[i],#prefix+1)
    local r=get(id)
    if not r or (prefix~='' and r.post~=x.post) then return err('UNAVAILABLE') end
    if a=='get' then
      if not visible(r) then return err('UNAVAILABLE') end
      table.insert(rows,public(r))
    elseif a=='own' then
      if r.uid~=user.id then return err('UNAVAILABLE') end
      if r.status~='deleted' then table.insert(rows,settled(own(r),r)) end
    else
      if a=='pending' and r.status~='pending' then return err('UNAVAILABLE') end
      if a=='reports' and (r.status~='approved' or not r.flags) then return err('UNAVAILABLE') end
      if a=='approved' and not visible(r) then return err('UNAVAILABLE') end
      local v=public(r)
      v.post=r.post
      v.status=r.status
      v.reportCount=r.flags and r.flags.count or 0
      v.reports=r.flags and r.flags.items or {}
      table.insert(rows,v)
    end
    last=id
  end
  local more=NO_VALUE
  if #ids>x.limit then more=last end
  return ok({rows=rows,after=more})
end
if a=='export' then
  if not take(K[5],3,3600) then return err('RATE_LIMIT') end
  if redis.call('ZCARD',K[12])>128 or redis.call('HLEN',K[13])>128 then return err('UNAVAILABLE') end
  local ids=redis.call('ZRANGE',K[12],0,127)
  local comments={}
  for _,member in ipairs(ids) do
    local id=string.match(member,'([^:]+)$')
    local r=get(id)
    if not r or r.uid~=user.id then return err('UNAVAILABLE') end
    if r.status~='deleted' then table.insert(comments,settled(exported(r),r)) end
  end
  local reports={}
  local rr=redis.call('HVALS',K[13])
  for _,v in ipairs(rr) do table.insert(reports,cjson.decode(v)) end
  return ok({user=user,comments=comments,reports=reports})
end
if a=='erase' then
  if redis.call('ZCARD',K[12])>128 or redis.call('HLEN',K[13])>128 then return err('UNAVAILABLE') end
  local mine={}
  for _,member in ipairs(redis.call('ZRANGE',K[12],0,127)) do
    local id=string.match(member,'([^:]+)$')
    local r=id and treeRow(id)
    if not r or r.uid~=user.id or member~=r.post..':'..r.id or not descendants(r) then return err('UNAVAILABLE') end
    table.insert(mine,r.id)
  end
  -- Preflight report epochs before erasing any account or comment. Legacy
  -- active reports without an epoch cannot be safely attributed after a
  -- moderation cycle; let the owner resolve that flagged comment first.
  local reports={}
  local reportIds={}
  local commentIds={}
  for _,raw in ipairs(redis.call('HVALS',K[13])) do
    local decoded,report=pcall(cjson.decode,raw)
    if not decoded or not validOwnReport(report) or reportIds[report.reportId] or commentIds[report.id] or
      redis.call('HGET',K[13],report.id)~=raw then return err('UNAVAILABLE') end
    reportIds[report.reportId]=true
    commentIds[report.id]=true
    local found,r=pcall(get,report.id)
    if not found or (r~=nil and (type(r)~='table' or r.id~=report.id or report.post~=r.post or (r.flags~=nil and
      (report.epoch==nil or not validActiveFlags(r.flags) or not ownReportMatchesFlags(report,r.flags))))) then return err('UNAVAILABLE') end
    if r and r.flags and report.epoch==r.flags.epoch then table.insert(reports,report) end
  end
  -- Reload each comment, because burying one can change another in the same thread.
  for _,id in ipairs(mine) do
    local r=get(id)
    bury(r,descendants(r))
    r.uid=''
    put(r)
  end
  for _,report in ipairs(reports) do
    local r=get(report.id)
    -- Old reports remain exportable, but can never mutate a new generation.
    -- Matching active reports decrement exactly once even if their details
    -- were not among the ten reasons retained on the comment.
    if r and r.flags and report.epoch==r.flags.epoch then
      for i,item in ipairs(r.flags.items) do
        if item.id==report.reportId then
          table.remove(r.flags.items,i)
          break
        end
      end
      r.flags.count=r.flags.count-1
      if r.flags.count==0 then
        r.flags=nil
        redis.call('ZREM',K[11],r.id)
      end
      put(r)
    end
  end
  redis.call('DEL',K[1],K[12],K[13],K[16])
  return ok()
end
if a~='create' and a~='report' and a~='delete' and a~='approve' and a~='reject' and a~='hide' then
  return err('INVALID')
end
local prior=redis.call('GET',K[6])
if prior then
  local old=cjson.decode(prior)
  if old.fingerprint~=x.fingerprint then return err('CONFLICT') end
  return old.response
end
local function finish(t)
  queueNotice()
  local response=ok(t)
  redis.call('SET',K[6],cjson.encode({fingerprint=x.fingerprint,response=response}),'EX',604800)
  return response
end
if admin then
  if not take(K[5],120,60) then return err('RATE_LIMIT') end
elseif a=='create' then
  if not take(K[5],8,600) then return err('RATE_LIMIT') end
elseif a=='report' then
  if not take(K[5],12,600) then return err('RATE_LIMIT') end
else
  if not take(K[5],30,600) then return err('RATE_LIMIT') end
end
if a=='create' then
  if redis.call('ZCARD',K[12])>=128 then return err('CAPACITY') end
  if redis.call('HEXISTS',K[7],x.id)==1 then return err('UNAVAILABLE') end
  local depth=0
  local root=x.id
  local children=nil
  if x.parentId~='' then
    local p=get(x.parentId)
    if not visible(p) then return err('PARENT') end
    if p.depth>=2 then return err('PARENT') end
    depth=p.depth+1
    root=p.root
    local old=redis.call('HGET',K[8],root)
    children={}
    if old then children=cjson.decode(old) end
    if #children>=64 then return err('CAPACITY') end
    table.insert(children,x.id)
  end
  local r={id=x.id,post=x.post,uid=user.id,author=user.displayName,body=x.body,
    createdAt=x.at,parentId=x.parentId,root=root,depth=depth,status='pending'}
  put(r)
  if children then redis.call('HSET',K[8],root,cjson.encode(children)) end
  redis.call('ZADD',K[10],0,r.id)
  redis.call('ZADD',K[12],0,r.post..':'..r.id)
  return finish({id=r.id,status='pending'})
end
local decoded,r=pcall(get,x.id)
if not decoded or (r~=nil and (type(r)~='table' or r.id~=x.id)) then return err('UNAVAILABLE') end
if not r or r.post~=x.post then return err('NOT_FOUND') end
if admin and r.status~=x.expected then return err('CONFLICT') end
if a=='report' then
  if not visible(r) then return err('NOT_FOUND') end
  if r.flags~=nil and not validActiveFlags(r.flags) then return err('UNAVAILABLE') end
  local priorReport=redis.call('HGET',K[13],r.id)
  if priorReport then
    local decoded,previous=pcall(cjson.decode,priorReport)
    if not decoded or not validOwnReport(previous) or previous.id~=r.id or previous.post~=r.post or
      previous.reportId~=x.reportId or (r.flags and (previous.epoch==nil or not ownReportMatchesFlags(previous,r.flags))) then return err('UNAVAILABLE') end
    if r.flags and previous.epoch==r.flags.epoch then return err('CONFLICT') end
  elseif hasSampledReport(r.flags,x.reportId) then return err('UNAVAILABLE')
  elseif redis.call('HLEN',K[13])>=128 then return err('CAPACITY') end
  if not validEpoch(x.auditId) or not validReportId(x.reportId) or not validReason(x.reason) or not validTime(x.at) then return err('UNAVAILABLE') end
  -- One report per account per active generation. A resolved old report
  -- does not block a later moderation cycle; its own-report slot is replaced.
  -- The count covers every report; only the first ten reasons stay on the comment.
  local flags=r.flags or {count=0,items={},epoch=x.auditId}
  local report={id=r.id,post=r.post,reason=x.reason,createdAt=x.at,reportId=x.reportId,epoch=flags.epoch}
  if not validOwnReport(report) then return err('UNAVAILABLE') end
  flags.count=flags.count+1
  if #flags.items<10 then table.insert(flags.items,{id=x.reportId,reason=x.reason,createdAt=x.at}) end
  r.flags=flags
  put(r)
  redis.call('HSET',K[13],r.id,cjson.encode(report))
  redis.call('ZADD',K[11],0,r.id)
  return finish({})
end
if a=='delete' and r.uid~=user.id then return err('NOT_FOUND') end
if a=='approve' then
  if r.status=='pending' or r.status=='hidden' then
    if r.parentId~='' then
      local p=get(r.parentId)
      if not visible(p) or p.depth+1~=r.depth then return err('PARENT') end
    end
    local replies=descendants(r)
    if not replies then return err('UNAVAILABLE') end
    redis.call('ZREM',K[10],r.id)
    r.status='approved'
    put(r)
    table.insert(replies,r)
    for _,v in ipairs(replies) do
      if visible(v) then
        redis.call('ZADD',K[9],0,v.post..':'..v.id)
        if v.flags then redis.call('ZADD',K[11],0,v.id) end
      end
    end
  elseif r.status=='approved' and r.flags then
    redis.call('ZREM',K[11],r.id)
    r.flags=nil
  else
    return err('CONFLICT')
  end
  put(r)
  audit(a,r,x.reason,x.actor)
  return finish({id=r.id,status=r.status,auditId=x.auditId})
end
if a=='reject' then
  if r.status~='pending' then return err('CONFLICT') end
  unlist(r)
  r.status='rejected'
  put(r)
  audit(a,r,x.reason,x.actor)
  return finish({id=r.id,status=r.status,auditId=x.auditId})
end
if a=='hide' and r.status~='approved' then return err('CONFLICT') end
if a=='delete' and r.status=='deleted' then return err('CONFLICT') end
local replies=descendants(r)
if not replies then return err('UNAVAILABLE') end
if a=='delete' then
  bury(r,replies)
else
  -- Replies keep their own status, so approving r again restores them.
  for _,child in ipairs(replies) do
    redis.call('ZREM',K[9],child.post..':'..child.id)
    redis.call('ZREM',K[11],child.id)
  end
  unlist(r)
  r.status='hidden'
  put(r)
  audit(a,r,x.reason,x.actor)
end
return finish({id=r.id,status=r.status,auditId=x.auditId})
`
