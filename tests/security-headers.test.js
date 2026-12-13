const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { cspHeaderValue } = require('../lib/security-headers');

test('nginx.conf sends exactly the CSP defined in lib/security-headers.js', () => {
    const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx.conf'), 'utf8');
    const match = conf.match(/add_header Content-Security-Policy "([^"]+)" always;/);
    assert.ok(match, 'CSP add_header line not found in nginx.conf');
    assert.equal(match[1], cspHeaderValue());
});

test('nginx.conf does not use add_header inside location blocks', () => {
    // An add_header in a location silently drops all server-level headers.
    const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx.conf'), 'utf8');
    const locations = conf.split(/\n\s*location\s/).slice(1);
    for (const block of locations) {
        const body = block.slice(0, block.indexOf('\n        }'));
        assert.doesNotMatch(body, /add_header/, `add_header in location ${block.split('{')[0].trim()}`);
    }
});
