// Read-only deployment diagnostic. Never print keys, response bodies or customer data.
async function checkBilling() {
  const env = process.env;
  if (env.VERCEL_ENV !== 'production' || env.RAZORPAY_AUTOPAY !== 'true') return;
  const key = (env.RAZORPAY_KEY_ID || env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '').trim();
  const secret = env.RAZORPAY_KEY_SECRET?.trim();
  if (!key.startsWith('rzp_live_') || !secret) {
    console.warn('Billing check missing live credentials');
    return;
  }
  for (const [name, id, amount] of [['Student',env.RAZORPAY_STUDENT_PLAN_ID,4900],['Pro',env.RAZORPAY_PRO_PLAN_ID,29900]]) {
    if (!/^plan_[a-zA-Z0-9]+$/.test(id)) continue;
    const res = await fetch('https://api.razorpay.com/v1/plans/'+id,{
      redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Basic '+Buffer.from(key+':'+secret).toString('base64')}
    });
    if (!res.ok) {
      console.warn('Billing check',name,res.status);
      if (res.status===401) return;
      continue;
    }
    const plan = await res.json();
    console.log('Billing check',name,plan.id===id && plan.item?.amount===amount &&
      plan.item.currency==='INR' && plan.period==='monthly' && plan.interval===1 ? 'verified':'mismatch');
  }
}
checkBilling().catch(()=>console.warn('Billing check unavailable'));
