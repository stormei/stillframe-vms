const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname,'../web',file),'utf8');
for (const file of ['static/platform/index.html','src/view.html']) {
  test(file+' shares mobile keyboard navigation with the desktop workspace', async t => {
    const {window:w} = new JSDOM(read(file),{runScripts:'outside-only'});
    t.after(() => w.close());
    const doc=w.document;
    w.matchMedia=()=>Object.assign(new w.EventTarget(),{matches:true});
    w.eval(read('static/platform/suite-ui.js'));
    if (file === 'src/view.html') await w.stillframeViews.review(doc.querySelector('sf-recording-review'));
    const unmount=w.mountStillframeShell();
    await unmount.ready;
    const workspace=doc.getElementById('workspaceNav');
    const viewer=workspace.querySelector('#viewer');
    viewer.hidden=false;
    const toggle=doc.querySelector('.navToggle');
    toggle.click();
    assert.equal(doc.activeElement,viewer);
    viewer.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await new Promise(resolve => setTimeout(resolve,5));
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(doc.activeElement,toggle);
    toggle.click();
    let navigated=0;
    viewer.onclick=()=>{navigated++};
    viewer.click();
    assert.equal(navigated,1);
    await new Promise(resolve => setTimeout(resolve,5));
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.ok(doc.querySelector(doc.querySelector('.skipLink').hash));
    unmount();
  });
}
