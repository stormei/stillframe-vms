const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const bundle = readFileSync(join(__dirname, '../web/static/platform/suite-ui.js'), 'utf8');

exports.mountRecorder = async window => {
  window.matchMedia ??= () => Object.assign(new window.EventTarget(),{matches:false});
  window.eval(bundle);
  return window.stillframeViews.recorder();
};

exports.loadAngular = window => window.eval(bundle);
