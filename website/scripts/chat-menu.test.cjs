const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');

function setup(desktop, preference = 'fixed') {
  const nodes = {};
  function element(id) {
    const classes = new Set();
    return nodes[id] ||= {
      dataset: {}, focus() {}, querySelector: () => null,
      setAttribute(key, value) { this[key] = value; },
      classList: {
        contains: key => classes.has(key),
        remove: (...keys) => keys.forEach(key => classes.delete(key)),
        toggle(key, on = !classes.has(key)) {
          if (on) classes.add(key); else classes.delete(key);
          return on;
        }
      }
    };
  }
  const ctx = vm.createContext({
    window: { matchMedia: () => ({matches:desktop}) },
    document: { body:element('body'), getElementById:element, querySelector:element,
      querySelectorAll:()=>[], dispatchEvent(){}, documentElement:{getAttribute:()=>preference} },
    Event, contextMenuChatId:null, readAloudMenuButton:null
  });
  for (const name of ['dismissChatMenus','setDrawerState','prefersPinnedSidebar','toggleSidebar',
    'closeSidebar','updateSidebarUI','toggleSidebarAccountMenu','toggleDownloadMenu','closeDownloadMenu',
    'closeSidebarAccountMenu','closeRailQuickMenu','closeMobileHeaderMenu','closeModelMenu',
    'closeMessageMoreMenus','closeChatContextMenu']) {
    const start=source.indexOf('function '+name+'(');
    assert.ok(start>=0,name);
    vm.runInContext(source.slice(start,source.indexOf('\n        }',start)+10),ctx);
  }
  ctx.updateSidebarUI();
  return {ctx,element};
}

test('fixed desktop menu restores reserved chat space on repeated toggles',()=>{
  const {ctx,element}=setup(true);
  for(let i=0;i<10;i++){
    ctx.toggleSidebar();
    assert.equal(element('sidebar').dataset.drawer,'closed');
    ctx.toggleSidebar();
    assert.equal(element('sidebar').dataset.drawer,'pinned');
    assert.equal(element('sidebar').inert,false);
  }
});
test('mobile and optional overlay drawer reset submenus on close',()=>{
  for(const {ctx,element} of [setup(false),setup(true,'collapsed')]){
    ctx.toggleSidebar();
    assert.equal(element('sidebar').dataset.drawer,'open');
    ctx.toggleSidebarAccountMenu();
    element('sidebarHelpSubmenu').classList.toggle('active',true);
    ctx.toggleSidebarAccountMenu();
    assert.equal(element('sidebarHelpSubmenu').classList.contains('active'),false);
    ctx.toggleSidebarAccountMenu();
    ctx.toggleDownloadMenu();
    assert.equal(element('sidebarAccountBtn')['aria-expanded'],'false');
    assert.equal(element('downloadMenu').classList.contains('active'),true);
    ctx.closeSidebar();
    assert.equal(element('downloadMenu').classList.contains('active'),false);
    assert.equal(element('sidebar').inert,true);
  }
});
