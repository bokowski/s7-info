/**
 * Content-Security-Policy shared by the Node app (helmet, used in local
 * development) and nginx (production, nginx.conf). The nginx.conf copy must be
 * identical to cspHeaderValue(); tests/security-headers.test.js checks this.
 */
const CONTENT_SECURITY_POLICY = {
    'default-src': ["'self'"],
    'base-uri': ["'self'"],
    'connect-src': ["'self'"],
    'font-src': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'self'"],
    'img-src': ["'self'", 'data:'],
    'object-src': ["'none'"],
    'script-src': ["'self'"],
    'script-src-attr': ["'none'"],
    // Inline style attributes are still used by the board's rendering code.
    'style-src': ["'self'", "'unsafe-inline'"]
};

function cspHeaderValue() {
    return Object.entries(CONTENT_SECURITY_POLICY)
        .map(([directive, sources]) => `${directive} ${sources.join(' ')}`)
        .join('; ');
}

module.exports = { CONTENT_SECURITY_POLICY, cspHeaderValue };
