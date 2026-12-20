'use client';

import { useEffect, useState } from 'react';
import styles from '@/app/(app)/account/account.module.css';

export function MonthlyControls({subscriptionId,state,amount,paidUntil}:{
  subscriptionId:string;state:string;amount:number;paidUntil:string|null;
}) {
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const ended=['cancelled','completed','expired'].includes(state);
  const pending=['pending','halted','paused'].includes(state);
  const date=paidUntil && new Date(paidUntil).toLocaleDateString('en-IN',{dateStyle:'medium'});
  // Recover if the customer closed Checkout or the invoice arrived after the callback.
  useEffect(()=>{
    if (ended || busy || (paidUntil && Date.parse(paidUntil)>Date.now())) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let attempts=0;
    async function check() {
      try {
        const result=await fetch('/api/razorpay/monthly',{method:'POST',signal:controller.signal,
          headers:{'Content-Type':'application/json','x-lexino-auth':'1'},
          body:JSON.stringify({action:'refresh',subscriptionId})});
        if (result.ok) {
          const data=await result.json();
          if (!controller.signal.aborted && (data.state!==state || Date.parse(data.expiresAt)>Date.now())) {
            window.location.reload();
            return;
          }
        } else if (result.status<500) return;
      } catch { /* Retry transient connection failures. */ }
      if (!controller.signal.aborted && ++attempts<5) timer=setTimeout(check,5000);
    }
    void check();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[subscriptionId,state,paidUntil,busy,ended]);
  async function update(action:'cancel'|'refresh') {
    if (action==='cancel' && !window.confirm('Stop future AutoPay charges? Your paid access will continue until the end of this billing period.')) return;
    setBusy(true);
    try {
      const res=await fetch('/api/razorpay/monthly',{method:'POST',
        headers:{'Content-Type':'application/json','x-lexino-auth':'1'},body:JSON.stringify({action,subscriptionId})});
      if (!res.ok) throw Error();
      window.location.reload();
    } catch { setMessage('Unable to confirm billing status. Please refresh or contact support.');setBusy(false); }
  }
  return <div>
    <p>{ended?'AutoPay off':pending?'AutoPay needs attention':state==='active'?'AutoPay on':'Awaiting payment confirmation'} · ₹{amount/100}/month</p>
    {!ended && date && state==='active' && <p>Next billing date {date}</p>}
    {!ended && <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
      <button className={styles.upgrade} disabled={busy} onClick={()=>update('refresh')}>Refresh status</button>
      <button className={styles.upgrade} style={{background:'transparent',color:'#cef7ed',border:'1px solid #427568'}}
        disabled={busy} onClick={()=>update('cancel')}>Turn off AutoPay</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </div>;
}
