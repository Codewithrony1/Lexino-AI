'use client';

import Link from 'next/link';
import { CompactEncrypt, compactDecrypt, importJWK, base64url } from 'jose';
import { useEffect, useState, type FormEvent } from 'react';
import { categories } from './categories';
import s from './prediction.module.css';

type Result = {sample:boolean;title:string;details:Record<string,string>};

export default function Form({category}:{category?:string}) {
  const [choice,setChoice] = useState(category || 'kundali');
  const selected = categories.find(([key])=>key===choice)!;
  const [result,setResult] = useState<Result>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [ready,setReady] = useState(false);
  useEffect(()=>{
    if (window.isSecureContext && window.crypto?.subtle) setReady(true);
    else setError('Please open this page over HTTPS or localhost.');
  },[]);

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const config = await fetch('/prediction/submit',{cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});
      if (!config.ok) throw Error();
      const publicKey = await importJWK(await config.json(),'RSA-OAEP-256');
      const reply = crypto.getRandomValues(new Uint8Array(32));
      const message = JSON.stringify({data:{...data,category:choice},reply:base64url.encode(reply),issued:Math.floor(Date.now()/1000)});
      const body = await new CompactEncrypt(new TextEncoder().encode(message))
        .setProtectedHeader({alg:'RSA-OAEP-256',enc:'A256GCM'}).encrypt(publicKey);
      const response = await fetch('/prediction/submit',{
        method:'POST',headers:{'Content-Type':'application/jose'},credentials:'omit',
        referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',body,signal:AbortSignal.timeout(50000)
      });
      if (response.status===422) return setError('Check your name, date, time and place of birth.');
      if (!response.ok) throw Error();
      const {plaintext}=await compactDecrypt(await response.text(),reply,{
        keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM']
      });
      const {result:r,category:key} = JSON.parse(new TextDecoder().decode(plaintext));
      if (key!==choice || typeof r?.title!=='string' || typeof r.sample!=='boolean' ||
        !r.details || !Object.values(r.details).every(v=>typeof v==='string')) throw Error();
      setResult(r);
    } catch {
      setError('The prediction service is unavailable. Please try again in a moment.');
    } finally {setBusy(false)}
  }

  return <main className={s.page}>
    <div className={s.wrap}>
      <nav><Link href="/prediction">✧ &nbsp; Predict LAIs</Link>
        <Link href={category?'/prediction':'/'}>← {category?'All categories':'Lexino AI'}</Link></nav>
      <header><small>{category?'PREDICT LAIs':'LEXINO AI · PREDICTIONS'}</small>
        <h1>{category?selected[2]:'What would you like to explore?'}</h1>
        <p>{category?selected[3]:'Explore a category or try the quick form below.'}</p>
      </header>
      {!category && <div className={s.grid}>{categories.map(([key,icon,title,desc])=>
        <Link key={key} href={'/prediction/'+key}><span>{icon}</span><strong>{title}</strong><p>{desc}</p></Link>)}</div>}
      <div className={s.columns}>
        <form autoComplete="off" method="post" onSubmit={submit} onChange={()=>{setResult(undefined);setError('')}}>
          <fieldset disabled={busy || !ready}>
            <legend>Birth details</legend>
            {!category && <label>Category<select value={choice} onChange={e=>setChoice(e.target.value)}>
              {categories.map(([key,,title])=><option key={key} value={key}>{title}</option>)}</select></label>}
            {choice==='daily' && <label>Period<select name="period"><option value="daily">Daily</option>
              <option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>}
            <label>Name<input name="name" placeholder="Full name" required maxLength={100}/></label>
            <div className={s.pair}>
              <label>Date of birth<input name="dob" type="date" required/></label>
              <label>Birth time<input name="birth_time" type="time" required/></label>
            </div>
            <label>Birth place<input name="birth_place" placeholder="City, country" required maxLength={160}/></label>
            <button>{busy?'Prediction calculate ho raha hai...':'Calculate prediction →'}</button>
          </fieldset>
        </form>
        <section aria-live="polite">
          <small>{result?.sample?'SAMPLE RESULT':'YOUR REPORT'}</small>
          {busy?<p role="status">Prediction calculate ho raha hai...</p>:error?<p role="alert">{error}</p>:result?
            <><h2>{result.title}</h2>{result.sample && <p>Illustration only. These values are not calculated from your birth details.</p>}
            <dl>{Object.entries(result.details).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></>:
            <><h2>{selected[2]}</h2><p>Preview the report with fictional details. The calculator currently returns sample data.</p></>}
        </section>
      </div>
      <footer>Astrology and numerology are traditional beliefs without scientific predictive validation. Outcomes are uncertain. Financial examples are educational only.</footer>
    </div>
  </main>;
}
