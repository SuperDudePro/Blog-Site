import {confirmLogin,createPost,takeLoginToken,readSession,createEraser} from './client-contract.mjs';
// Dedicated document only; no analytics, router, browser storage, or automatic verification.
export function mountLogin({window,document,post=createPost(),enabled=false,qualification=false}){
  if (qualification && !enabled) return mountQualification({window,document});
  const status=document.getElementById('login-status');
  const form=document.getElementById('login-form');
  const name=document.getElementById('login-name');
  const button=document.getElementById('login-submit');
  let token=takeLoginToken(window,'comment_verify');
  let busy=false;
  const finish=(message)=>{token=null;form.hidden=true;button.disabled=true;status.textContent=message;};
  if(!enabled){finish('Comments are not currently available.');return;}
  if(!token){finish('Open a valid sign-in link from your email.');return;}
  status.textContent='Confirm the name you want displayed with your comments.';
  form.hidden=false;button.disabled=false;
  form.addEventListener('submit',async(event)=>{
    event.preventDefault();
    if(busy||!token)return;
    const displayName=name.value.trim().normalize('NFC');
    if(!displayName||displayName.length>60){status.textContent='Enter a display name up to 60 characters.';return;}
    busy=true;button.disabled=true;
    const claimed=token;token=null;
    status.textContent='Confirming your sign-in…';
    try {
      const outcome=await confirmLogin(post,claimed,displayName);
      if(outcome.state==='signed_in'){finish('You are signed in. Return to the article to comment.');return;}
      if(outcome.state==='expired'){finish('This link has expired or was already used. Request another sign-in link.');return;}
      // A lost response may have consumed the one-time token. Never replay automatically.
      // Leave no token in the form; the reader can check their article session or request a new link.
      finish('Sign-in was not confirmed. Return to the article to check your session or request a new link.');
    }catch{finish('Sign-in was not confirmed. Return to the article to check your session or request a new link.');}
    finally{busy=false;}
  });
  window.addEventListener('pagehide',()=>{token=null;form.hidden=true;button.disabled=true;});
}


// Qualification appears only under its independent build flag. No real article
// comment mount is enabled. The server enforces all identity/thread/key bounds.
export function mountQualification({window,document,fetchImpl=window.fetch.bind(window),newKey=()=>window.crypto.randomUUID()}) {
  const byId=id=>document.getElementById(id);
  const panel=byId('qualification-panel'), key=byId('qualification-key'), email=byId('qualification-email');
  const status=byId('login-status'), form=byId('login-form'), name=byId('login-name'), button=byId('login-submit');
  const signIn=byId('qualification-signin'), actionForm=byId('qualification-action'), result=byId('qualification-result');
  const slug='wilbert-comments-qualification';
  let token=takeLoginToken(window,'comment_verify'), busy=false;
  const authorized=()=>/^[a-f0-9]{64}$/.test(key.value);
  const guardedFetch=(url,opts={})=>{
    if(!authorized())throw new Error('Enter the qualification key first.');
    return fetchImpl(url,{...opts,headers:{...opts.headers,'x-comments-qualification-key':key.value}});
  };
  const post=createPost(guardedFetch);
  const eraser=createEraser(post,()=>{});
  const show=text=>{result.textContent=typeof text==='string'?text:JSON.stringify(text,null,2);};
  const codes=new Set(['aborted','network_error','service_unavailable','rate_limited','unauthorized','csrf_invalid',
    'origin_rejected','invalid_token','post_not_allowed','parent_not_allowed','validation_error','conflict','unknown_error']);
  const uncertain=new Set(['aborted','network_error','service_unavailable','unknown_error','unexpected_receipt']);
  const statuses=new Set(['pending','approved','rejected','hidden']);
  const validId=v=>typeof v==='string'&&/^[0-9]{13}-[a-f0-9]{32}$/.test(v);
  const validDate=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString()===v;
  const validText=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max;
  const validCursor=v=>v===null||(typeof v==='string'&&/^[0-9]{13}-[a-f0-9]{32}\.[a-f0-9]{64}$/.test(v));
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const failure=()=>({state:'not confirmed',code:'unexpected_receipt'});
  const safeFailure=reply=>({state:'not confirmed',code:codes.has(reply?.code)?reply.code:'unknown_error'});
  const row=(r,operation)=>{
    if(!object(r)||!validId(r.id)||!(r.parentId===null||validId(r.parentId))||!validText(r.body,2000)||!validDate(r.createdAt))throw Error('Invalid row');
    if(operation!=='get'&&!statuses.has(r.status))throw Error('Invalid status');
    if(operation!=='own'&&!validText(r.author,60))throw Error('Invalid author');
    if(operation==='export'&&r.post!==slug)throw Error('Invalid post');
    return {id:r.id,parentId:r.parentId,author:operation==='own'?undefined:r.author,body:r.body,status:operation==='get'?undefined:r.status,createdAt:r.createdAt,post:operation==='export'?r.post:undefined};
  };
  const project=(operation,reply,id)=>{
    if(!object(reply)||reply.ok!==true)return safeFailure(reply);
    try {
      if(operation==='get'||operation==='own'){
        if(!Array.isArray(reply.comments)||reply.comments.length>25||!validCursor(reply.nextCursor))return failure();
        return {comments:reply.comments.map(r=>row(r,operation)),nextCursor:reply.nextCursor};
      }
      if(operation==='export'){
        if(!Array.isArray(reply.comments)||reply.comments.length>128||!Array.isArray(reply.reports)||reply.reports.length>128||
          !object(reply.user)||!validText(reply.user.displayName,60)||!validDate(reply.exportedAt))return failure();
        return {exportedAt:reply.exportedAt,user:{displayName:reply.user.displayName},comments:reply.comments.map(r=>row(r,operation)),
          reports:reply.reports.map(r=>{
            if(!object(r)||!validId(r.id)||r.post!==slug||!validText(r.reason,300)||!validDate(r.createdAt))throw Error('Invalid report');
            return {id:r.id,post:r.post,reason:r.reason,createdAt:r.createdAt};
          })};
      }
      if(operation==='create'){
        if(!validId(reply.id)||reply.status!=='pending')return failure();
        return {state:'confirmed',id:reply.id,status:'pending'};
      }
      if(operation==='delete'){
        if(!validId(reply.id)||reply.id!==id)return failure();
        return {state:'confirmed',id:reply.id};
      }
      return {state:'confirmed'};
    } catch {return failure();}
  };
  const keys=new Map();
  const mutationKey=slot=>{
    if(!keys.has(slot))keys.set(slot,newKey());
    return keys.get(slot);
  };
  const run=async fn=>{
    if(busy)return;
    if(!authorized()){show('Enter the qualification key first.');return;}
    busy=true;
    try{await fn();}catch{show('Test action was not confirmed. Check state before retrying.');}
    finally{busy=false;}
  };
  panel.hidden=false;
  status.textContent=token?'Confirm this test sign-in after entering the qualification key.':'Private test route. Enter the qualification key to start.';
  form.hidden=!token;button.disabled=!token;
  signIn.addEventListener('submit',event=>{
    event.preventDefault();
    void run(async()=>{
      const to=email.value.trim().toLowerCase();
      if(!to)return show('Enter the configured test email.');
      const reply=await post({action:'signin',email:to});
      show(reply?.ok===true?'Sign-in request accepted. Check the authorized test inbox.':safeFailure(reply));
    });
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    void run(async()=>{
      if(!token)return;
      const displayName=name.value.trim().normalize('NFC');
      if(!displayName||displayName.length>60)return show('Enter a synthetic display name of up to 60 characters.');
      const claimed=token;token=null;form.hidden=true;button.disabled=true;
      const outcome=await confirmLogin(post,claimed,displayName);
      status.textContent=outcome.state==='signed_in'?'Test sign-in confirmed.':'Test sign-in was not confirmed; do not replay the link.';
    });
  });
  actionForm.addEventListener('submit',event=>{
    event.preventDefault();
    void run(async()=>{
      const operation=byId('qualification-operation').value,id=byId('qualification-id').value.trim();
      const body=byId('qualification-body').value.trim();
      if(operation==='get'){
        const response=await guardedFetch('/api/comments?post='+slug,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error'});
        const value=await response.json();
        show(!response.ok&&value?.ok===true?failure():project('get',value));return;
      }
      const session=await readSession(post);
      if(!session.ok)return show(safeFailure(session));
      if(operation==='session')return show(session.user?{signedIn:true,displayName:session.user.displayName}:{signedIn:false});
      if(!session.user||!session.csrf)return show('Test identity is not signed in.');
      const csrf=session.csrf;
      if(operation==='erase'){
        const outcome=await eraser(csrf,body);
        if(outcome.state==='erased')keys.clear();
        show({state:outcome.state});return;
      }
      let payload,slot;
      const idem=()=>{slot=JSON.stringify(operation==='delete'?[operation,id]:[operation,id||null,body]);return mutationKey(slot);};
      if(operation==='own')payload={action:operation,csrf,post:slug,cursor:null};
      else if(operation==='export'||operation==='signout')payload={action:operation,csrf};
      else if(operation==='create')payload={action:operation,csrf,post:slug,parentId:id||null,body,idempotencyKey:idem()};
      else if(operation==='report')payload={action:operation,csrf,post:slug,id,reason:body,idempotencyKey:idem()};
      else if(operation==='delete')payload={action:operation,csrf,post:slug,id,idempotencyKey:idem()};
      else return show('Unknown test action.');
      const reply=await post(payload);
      // None of these operations return session tokens. Show only the normalized
      // reply needed to validate the synthetic thread; do not expose key or csrf.
      const receipt=project(operation,reply,id);
      if(slot&&(receipt.state==='confirmed'||!uncertain.has(receipt.code)))keys.delete(slot);
      if(operation==='signout'&&receipt.state==='confirmed')keys.clear();
      show(receipt);
    });
  });
  window.addEventListener('pagehide',()=>{token=null;key.value='';email.value='';form.hidden=true;button.disabled=true;result.textContent='';keys.clear();});
}
