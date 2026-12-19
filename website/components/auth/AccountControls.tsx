'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './AccountControls.module.css';

type Profile = { fullName:string; firstName:string; imageUrl:string; emailAddresses:{emailAddress:string}[] };

export function useUser() {
  const [user,setUser] = useState<Profile|null>();
  useEffect(() => {
    fetch('/api/auth/session').then(r => r.ok ? r.json() : null).then(setUser).catch(()=>setUser(null));
  }, []);
  return {user,isLoaded:user !== undefined};
}

export async function signOut() {
  const res = await fetch('/api/auth/session',{method:'DELETE',headers:{'x-lexino-auth':'1'}});
  if (!res.ok) throw new Error('Sign out failed');
}

export function UserButton({afterSignOutUrl}:{afterSignOutUrl:string}) {
  const {user} = useUser();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [position,setPosition] = useState<{top:number;right:number}|null>(null);
  useEffect(()=>{
    if (!position) return;
    const close = () => setPosition(null);
    const outside = (e:Event) => {
      if (!(e.target instanceof Node) || (!button.current?.contains(e.target) && !popup.current?.contains(e.target))) close();
    };
    const escape = (e:KeyboardEvent) => {
      if(e.key==='Escape'){close();button.current?.focus();}
    };
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside);
    document.addEventListener('keydown',escape);
    document.addEventListener('lexino:close-avatar',close);
    window.addEventListener('resize',close);
    window.addEventListener('scroll',outside,true);
    popup.current?.querySelector('a')?.focus({preventScroll:true});
    return ()=>{
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('focusin',outside);
      document.removeEventListener('keydown',escape);
      document.removeEventListener('lexino:close-avatar',close);
      window.removeEventListener('resize',close);
      window.removeEventListener('scroll',outside,true);
    };
  },[position]);
  if (!user) return null;
  const email=user.emailAddresses[0].emailAddress;
  return <>
    <button ref={button} type="button" aria-label="Account menu" aria-expanded={!!position}
      aria-controls={position?'account-popover':undefined} className={'clerk-header-avatar '+styles.avatar}
      onClick={e=>{
        if(position) return setPosition(null);
        document.dispatchEvent(new Event('lexino:open-avatar'));
        const rect=e.currentTarget.getBoundingClientRect();
        setPosition({top:rect.bottom+10,right:Math.max(12,window.innerWidth-rect.right)});
      }}>
      {user.imageUrl ? <img alt="" src={user.imageUrl}/> : (user.firstName || email)[0]?.toUpperCase()}
    </button>
    {position && createPortal(<div ref={popup} className={styles.popover} id="account-popover" style={position}>
      <strong>{user.fullName || 'Lexino AI'}</strong><small>{email}</small>
      <a href="/account">Manage account <span aria-hidden="true">→</span></a>
      <button onClick={async()=>{await signOut();location.assign(afterSignOutUrl)}}>Sign out</button>
    </div>,document.body)}
  </>;
}

export function UserProfile({name,email,avatar}:{name:string;email:string;avatar:string}) {
  const [saved,setSaved]=useState(name);
  const [draft,setDraft]=useState(name);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  return <form className={styles.profile} onSubmit={async e=>{
    e.preventDefault();
    const value=draft.trim();
    if(!value || busy || value===saved) return;
    setBusy(true);
    try {
      const res=await fetch('/api/auth/session',{method:'PATCH',headers:{'x-lexino-auth':'1','Content-Type':'application/json'},body:JSON.stringify({name:value})});
      if(!res.ok) throw new Error();
      setSaved(value);setDraft(value);setStatus('Changes saved');
    } catch {setStatus('Could not save. Please try again.')}
    finally {setBusy(false);}
  }}>
    <div className={styles.identity}>
      {avatar?<img src={avatar} alt=""/>:<span>{(saved||email)[0]?.toUpperCase()}</span>}
      <div><strong>{saved}</strong><small>{email}</small></div>
    </div>
    <label>Full name<input required maxLength={100} autoComplete="name" value={draft} disabled={busy}
      onChange={e=>{setDraft(e.target.value);setStatus('')}}/></label>
    <div className={styles.actions}>
      <button disabled={busy || !draft.trim() || draft.trim()===saved}>{busy?'Saving…':'Save changes'}</button>
      <button type="button" disabled={busy} onClick={async()=>{
        try{await signOut();location.assign('/login')}catch{setStatus('Could not sign out. Please retry.')}
      }}>Sign out</button>
    </div>
    <small role="status">{status}</small>
  </form>;
}
