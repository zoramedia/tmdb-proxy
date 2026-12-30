'use strict';

const https = require('https');
const querystring = require('querystring');
const { URLSearchParams } = require('url');

const UPSTREAM_HOST = 'api.themoviedb.org';

// Credentials used only when the caller did not provide their own credential
// and the presence gate header `x-zora-token` is supplied.
const BUILTIN_V3_API_KEY = 'e6e587c5b666b3aab31d5c26d2e4e8f6';
const BUILTIN_V4_READ_ACCESS_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJlNmU1ODdjNWI2NjZiM2FhYjMxZDVjMjZkMmU0ZThmNiIsIm5iZiI6MTc4MTQ1MDI0NS4zMzIsInN1YiI6IjZhMmVjNjA1MjcwM2NjMWUzYTRhYzNlMiIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.b_K2Ciqx-wj6xtbHcLA6APkA3H9-SrQpzILzM8Q1MGo';

const HOP_BY_HOP_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
]);

const RESPONSE_HOP_BY_HOP_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
]);

const PREFLIGHT_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,HEAD,PUT,POST,DELETE,OPTIONS',
    'access-control-allow-headers': 'Authorization,Content-Type,X-Requested-With,Accept,Origin,If-Modified-Since,Cache-Control,Range,User-Agent,DNT,x-zora-token',
    'access-control-max-age': '600',
    'vary': 'Access-Control-Request-Method, Access-Control-Request-Headers',
    'content-type': 'text/plain; charset=utf-8',
    'content-length': '0',
};

function hasHeader(headers, name) {
    const wanted = name.toLowerCase();
    return Object.keys(headers || {}).some((key) => key.toLowerCase() === wanted);
}

function getHeader(headers, name) {
    const wanted = name.toLowerCase();
    const key = Object.keys(headers || {}).find((candidate) => candidate.toLowerCase() === wanted);
    return key === undefined ? undefined : headers[key];
}

function copyRequestHeaders(headers, bodyLength) {
    const copied = {};

    for (const [name, value] of Object.entries(headers || {})) {
        const lowerName = name.toLowerCase();

        if (value === undefined) continue;
        if (lowerName === 'host' || lowerName === 'x-zora-token') continue;
        if (lowerName === 'content-length') continue;
        if (HOP_BY_HOP_HEADERS.has(lowerName)) continue;

        copied[lowerName] = value;
    }

    if (bodyLength > 0) copied['content-length'] = String(bodyLength);
    return copied;
}

function getApiVersion(rawUrl) {
    const queryIndex = rawUrl.indexOf('?');
    const pathname = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);

    if (/^\/3(?:\/|$)/.test(pathname)) return 3;
    if (/^\/4(?:\/|$)/.test(pathname)) return 4;
    return null;
}

function hasCallerApiKey(rawUrl) {
    const queryIndex = rawUrl.indexOf('?');
    if (queryIndex === -1) return false;

    const query = rawUrl.slice(queryIndex + 1).split('#', 1)[0];
    return new URLSearchParams(query).getAll('api_key').some((value) => value.trim().length > 0);
}

function hasNonEmptyHeaderValue(headers, name) {
    const value = getHeader(headers, name);
    if (value === undefined || value === null) return false;
    if (Array.isArray(value)) return value.some((item) => String(item).trim().length > 0);
    return String(value).trim().length > 0;
}

function removeEmptyApiKeyParams(rawUrl) {
    const queryIndex = rawUrl.indexOf('?');
    if (queryIndex === -1) return rawUrl;

    const params = new URLSearchParams(rawUrl.slice(queryIndex + 1).split('#', 1)[0]);
    if (!params.has('api_key')) return rawUrl;

    params.delete('api_key');
    const query = params.toString();
    return `${rawUrl.slice(0, queryIndex)}${query ? `?${query}` : ''}`;
}

function appendQueryParam(rawUrl, name, value) {
    let separator = '?';
    if (rawUrl.includes('?')) {
        separator = rawUrl.endsWith('?') || rawUrl.endsWith('&') ? '' : '&';
    }
    return `${rawUrl}${separator}${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
}

/**
 * Resolve the URL and headers to send to TMDB. This function does not perform I/O.
 *
 * Credential precedence for /3 and /4:
 *   1. A non-empty caller-supplied `api_key` query value or Authorization
 *      header is forwarded untouched. No x-zora-token is needed, even if that key is invalid.
 *   2. Otherwise, x-zora-token must be present (its value is irrelevant); the
 *      built-in v3 key or v4 read access token is used without being exposed in a response.
 *   3. Otherwise, fail with the same generic invalid-parameters result.
 */
function buildUpstreamRequest(req, bodyLength = 0) {
    const rawUrl = typeof req.url === 'string' && req.url.length > 0 ? req.url : '/';
    const version = getApiVersion(rawUrl);
    const headers = copyRequestHeaders(req.headers, bodyLength);
    let upstreamUrl = rawUrl;

    if (version !== null) {
        const callerProvidedCredential = hasNonEmptyHeaderValue(headers, 'authorization') || hasCallerApiKey(rawUrl);

        if (!callerProvidedCredential) {
            if (!hasHeader(req.headers, 'x-zora-token')) {
                return { error: 'invalid_parameters' };
            }

            // Empty credential slots are not caller credentials. Remove them so
            // the built-in credential is the one TMDB actually validates.
            upstreamUrl = removeEmptyApiKeyParams(upstreamUrl);
            delete headers.authorization;

            if (version === 3) {
                upstreamUrl = appendQueryParam(upstreamUrl, 'api_key', BUILTIN_V3_API_KEY);
            } else {
                headers.authorization = `Bearer ${BUILTIN_V4_READ_ACCESS_TOKEN}`;
            }
        }
    }

    return { path: upstreamUrl, headers, version };
}

function serializeBody(body, contentType) {
    if (body === undefined) return Buffer.alloc(0);
    if (Buffer.isBuffer(body)) return body;
    if (typeof body === 'string') return Buffer.from(body);
    if (body instanceof Uint8Array) return Buffer.from(body);
    if (body instanceof ArrayBuffer) return Buffer.from(body);

    const mime = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
    if (mime === 'application/x-www-form-urlencoded' && body && typeof body === 'object') {
        return Buffer.from(querystring.stringify(body));
    }
    if (typeof body === 'object') return Buffer.from(JSON.stringify(body));
    return Buffer.from(String(body));
}

async function readRequestBody(req) {
    const contentType = getHeader(req.headers, 'content-type');

    if (Object.prototype.hasOwnProperty.call(req, 'rawBody') && req.rawBody !== undefined && req.rawBody !== null) {
        return serializeBody(req.rawBody, contentType);
    }

    if (Object.prototype.hasOwnProperty.call(req, 'body') && req.body !== undefined) {
        return serializeBody(req.body, contentType);
    }

    if (req.readableEnded) return Buffer.alloc(0);

    const chunks = [];
    for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

function sendInvalidParameters(res) {
    const payload = JSON.stringify({
        success: false,
        status_code: 400,
        status_message: '参数不对',
    });

    res.statusCode = 400;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', Buffer.byteLength(payload));
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-expose-headers', '*');
    res.end(payload);
}

function sendUpstreamError(res) {
    const payload = JSON.stringify({
        success: false,
        status_code: 502,
        status_message: 'Upstream request failed.',
    });

    res.statusCode = 502;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', Buffer.byteLength(payload));
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-expose-headers', '*');
    res.end(payload);
}

function proxyToTmdb(req, res, route, body) {
    return new Promise((resolve) => {
        let finished = false;
        const done = () => {
            if (finished) return;
            finished = true;
            resolve();
        };

        const upstreamRequest = https.request({
            hostname: UPSTREAM_HOST,
            port: 443,
            method: req.method || 'GET',
            path: route.path,
            headers: route.headers,
        }, (upstreamResponse) => {
            res.statusCode = upstreamResponse.statusCode || 502;

            for (const [name, value] of Object.entries(upstreamResponse.headers)) {
                if (value === undefined) continue;
                if (RESPONSE_HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
                res.setHeader(name, value);
            }

            res.once('finish', done);
            res.once('close', done);
            upstreamResponse.once('error', () => {
                res.destroy();
                done();
            });
            upstreamResponse.pipe(res);
        });

        upstreamRequest.once('error', (error) => {
            if (!res.headersSent) {
                sendUpstreamError(res);
            } else {
                res.destroy();
            }
            if (error && error.code) console.error('tmdb-proxy upstream error:', error.code);
            done();
        });

        res.once('close', () => {
            if (!res.writableEnded) upstreamRequest.destroy();
        });

        if (body.length > 0) upstreamRequest.write(body);
        upstreamRequest.end();
    });
}

async function handler(req, res) {
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'OPTIONS') {
        res.writeHead(200, PREFLIGHT_HEADERS);
        res.end();
        return;
    }

    try {
        const body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readRequestBody(req);
        const route = buildUpstreamRequest(req, body.length);

        if (route.error === 'invalid_parameters') {
            sendInvalidParameters(res);
            return;
        }

        await proxyToTmdb(req, res, route, body);
    } catch (error) {
        if (!res.headersSent) sendUpstreamError(res);
        else res.destroy();
        if (error && error.code) console.error('tmdb-proxy error:', error.code);
    }
}

module.exports = handler;
module.exports.__internals = {
    buildUpstreamRequest,
    serializeBody,
};
