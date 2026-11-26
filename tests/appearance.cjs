const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const script = fs.readFileSync(path.join(__dirname,'../web/static/platform/suite-ui.js'),'utf8');

test('all ten palettes support both modes, preview rollback and durable saving', async t => {
  const dom = new JSDOM('', {runScripts:'outside-only', url:'http://fixture.invalid'});
  t.after(() => dom.window.close());
  const w = dom.window, doc = w.document;
  w.HTMLDialogElement.prototype.showModal = function(){ this.open = true; };
  w.HTMLDialogElement.prototype.close = function(){ this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.eval(script);
  const ui = w.stillframeAppearance;
  const settle = () => new Promise(resolve => setTimeout(resolve,5));
  const find = selector => doc.querySelector(selector);
  const header = () => doc.documentElement.style.getPropertyValue('--tx-surface-header');
  await ui.open();
  const presets = doc.querySelectorAll('.appearancePresets button');
  assert.equal(presets.length,10);
  for (const mode of ['dark','light']) {
    find('[data-mode='+mode+']').click();await settle();
    for (const preset of presets) {
      preset.click();await settle();
      assert.equal(preset.getAttribute('aria-pressed'),'true');
      assert.equal(find('[data-save]').disabled,false);
      assert.equal(doc.documentElement.dataset.theme,mode);
    }
  }
  find('[data-close]').click();await settle();
  assert.equal(header(),'#072746');
  await ui.open();
  find('.appearancePresets button').click();await settle();
  find('[data-save]').click();await settle();
  assert.equal(header(),'#005587');
  await ui.open();
  const buttonsColor = doc.querySelectorAll('.appearanceColors input')[1];
  buttonsColor.value = '#ffffff';
  buttonsColor.dispatchEvent(new w.Event('input'));await settle();
  assert.equal(find('[data-save]').disabled,true);
  assert.match(find('[role=alert]').textContent,/contrast/);
  find('[data-close]').click();await settle();
  ui.toggle();
  assert.equal(w.localStorage.getItem('stillframe.display-mode.v1'),'dark');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('stillframe.appearance.v1')),['#00859b','#005587','#005587']);
});

test('review keeps its mounted player and playback position through theme and workspace changes', async t => {
  const dom = new JSDOM('<sf-recording-review></sf-recording-review>',{runScripts:'outside-only',url:'http://fixture.invalid'});
  t.after(() => dom.window.close());
  const w = dom.window, doc = w.document;
  w.HTMLDialogElement.prototype.showModal = function(){this.open=true;};
  w.HTMLDialogElement.prototype.close = function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.eval(script);
  const review = await w.stillframeViews.review(doc.querySelector('sf-recording-review'));
  const player = doc.getElementById('player');
  player.currentTime = 12;
  review.showSources(true);
  await w.stillframeAppearance.open();
  doc.querySelector('[data-mode=dark]').click();
  doc.querySelector('[data-close]').click();
  review.showSources(false);
  await new Promise(resolve => setTimeout(resolve,5));
  assert.equal(doc.getElementById('player'),player);
  assert.equal(player.currentTime,12);
  assert.equal(doc.getElementById('view').hidden,false);
  review.destroy();
});
