'use client';

import { useEffect, useState } from 'react';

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
  const [open,setOpen] = useState(false);
  if (!user) return null;
  return <div style={{position:'relative'}}>
    <button aria-label="Account menu" aria-expanded={open} onClick={()=>setOpen(!open)}
      className="clerk-header-avatar" style={{borderRadius:'50%',width:34,height:34,overflow:'hidden',padding:0,cursor:'pointer'}}>
      {user.imageUrl ? <img alt="" width="34" height="34" src={user.imageUrl}/> : (user.firstName || user.emailAddresses[0].emailAddress)[0]?.toUpperCase()}
    </button>
    {open && <div className="clerk-header-popover" style={{position:'absolute',right:0,zIndex:100,display:'grid',gap:14,padding:18,width:205,background:'#101626',color:'white',borderRadius:14}}>
      <a href="/account" style={{color:'inherit'}}>Manage account</a>
      <button onClick={async()=>{await signOut();location.assign(afterSignOutUrl)}}>Sign out</button>
    </div>}
  </div>;
}

export function UserProfile() {
  const {user} = useUser();
  const [status,setStatus] = useState('');
  if (!user) return null;
  return <form style={{display:'grid',gap:16,padding:24}} onSubmit={async e=>{
    e.preventDefault();
    const name = new FormData(e.currentTarget).get('name');
    const res = await fetch('/api/auth/session',{method:'PATCH', headers:{'x-lexino-auth':'1','Content-Type':'application/json'},body:JSON.stringify({name})});
    setStatus(res.ok ? 'Profile updated' : 'Update failed');
  }}>
    <strong>Profile details</strong>
    <span>{user.emailAddresses[0].emailAddress}</span>
    <label>Full name <input name="name" required maxLength={100} defaultValue={user.fullName}/></label>
    <button>Save changes</button>
    <span role="status">{status}</span>
    <button type="button" onClick={async()=>{await signOut();location.assign('/login')}}>Sign out</button>
  </form>;
}
