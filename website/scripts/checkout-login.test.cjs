const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../public/lexino-website/script.js'),'utf8');
function setup(plan, authenticated) {
  const calls = [];
  const modal = {style:{}};
  const ctx = {
    URL, isRazorpayLoading:false, window:{addEventListener(){}},
    document:{getElementById:()=>modal},
    location:{href:'https://www.lexinoai.in/pricing?checkout='+plan,assign:url=>calls.push(url)},
    history:{replaceState:(_,__,url)=>calls.push(url.pathname+url.search)},
    fetch:async url=>{assert.equal(url,'/api/subscription/status');return {ok:true,json:async()=>({authenticated})}},
    initiateRazorpayPayment:id=>calls.push(id)
  };
  vm.runInNewContext(source.slice(source.indexOf('function loginForCheckout'),source.indexOf('function closeStudentModal')),ctx);
  return {ctx,calls,modal};
}
for(const plan of ['student','pro']) {
  test(plan+' requires login before checkout and resumes once',async()=>{
    const guest=setup(plan,false);
    await guest.ctx.openPlanCheckout(plan);
    assert.deepEqual(guest.calls,['/login?redirect_url='+encodeURIComponent('/pricing?checkout='+plan)]);
    assert.equal(guest.modal.style.display,undefined);
    const user=setup(plan,true);
    await user.ctx.resumePlanCheckout();
    assert.deepEqual(user.calls,plan==='student'?['/pricing']:['/pricing','pro']);
    if(plan==='student') assert.equal(user.modal.style.display,'flex');
    const expired=setup(plan,false);
    await expired.ctx.resumePlanCheckout();
    assert.deepEqual(expired.calls,['/pricing']);
  });
}
