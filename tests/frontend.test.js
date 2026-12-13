const test = require('node:test');
const assert = require('node:assert/strict');

const { escapeHtml } = require('../public/app/dom-utils');

test('escapeHtml neutralises markup and attribute breakouts', () => {
    assert.equal(
        escapeHtml(`"><img src=x onerror=alert('x')>`),
        '&quot;&gt;&lt;img src=x onerror=alert(&#39;x&#39;)&gt;'
    );
    assert.equal(escapeHtml('Großhesselohe & Pullach'), 'Großhesselohe &amp; Pullach');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(42), '42');
});
