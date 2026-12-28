import {confirmLogin,createPost,takeLoginToken} from './client-contract.mjs';
// Dedicated document only; no analytics, router, browser storage, or automatic verification.
export function mountLogin({window,document,post=createPost(),enabled=false}){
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
