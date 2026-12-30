'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/tmdb.js');

const { buildUpstreamRequest, serializeBody } = handler.__internals;

test('v3 without a caller key or x-zora-token is rejected without contacting upstream', () => {
    const route = buildUpstreamRequest({ url: '/3/configuration', headers: {} });
    assert.deepEqual(route, { error: 'invalid_parameters' });
});

test('missing credential returns HTTP 400 with a generic parameter error', async () => {
    for (const url of ['/3/configuration', '/4/list/1']) {
        const headers = {};
        const res = {
            statusCode: 200,
            headersSent: false,
            setHeader(name, value) {
                headers[name.toLowerCase()] = value;
            },
            end(chunk) {
                this.body = Buffer.from(chunk || '');
                this.headersSent = true;
            },
        };

        await handler({ method: 'GET', url, headers: {} }, res);

        assert.equal(res.statusCode, 400);
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), {
            success: false,
            status_code: 400,
            status_message: '参数不对',
        });
        assert.doesNotMatch(res.body.toString('utf8'), /x-zora-token/i);
        assert.match(headers['content-type'], /^application\/json/);
    }
});

test('v3 uses the built-in v3 api_key when x-zora-token is present with any value', () => {
    for (const value of ['', 'anything', '0']) {
        const route = buildUpstreamRequest({
            url: '/3/configuration',
            headers: { 'x-zora-token': value },
        });
        assert.equal(route.error, undefined);
        assert.match(route.path, /^\/3\/configuration\?api_key=[0-9a-f]{32}$/);
        assert.equal(route.headers['x-zora-token'], undefined);
        assert.equal(route.headers.authorization, undefined);
    }
});

test('v3 built-in api_key is appended without changing the existing query string', () => {
    const route = buildUpstreamRequest({
        url: '/3/search/movie?query=Inception&language=zh-CN&page=1',
        headers: { 'X-Zora-Token': 'any-value' },
    });
    assert.match(route.path, /^\/3\/search\/movie\?query=Inception&language=zh-CN&page=1&api_key=[0-9a-f]{32}$/);
});

test('v3 caller api_key is forwarded unchanged and does not require x-zora-token', () => {
    const route = buildUpstreamRequest({
        url: '/3/configuration?api_key=caller-key&language=zh-CN',
        headers: {},
    });
    assert.equal(route.path, '/3/configuration?api_key=caller-key&language=zh-CN');
    assert.equal(route.headers.authorization, undefined);
});

test('v3 caller Authorization is forwarded unchanged and does not require x-zora-token', () => {
    const route = buildUpstreamRequest({
        url: '/3/configuration',
        headers: { authorization: 'Bearer caller-token' },
    });
    assert.equal(route.path, '/3/configuration');
    assert.equal(route.headers.authorization, 'Bearer caller-token');
});

test('empty credential slots are treated as absent and do not break built-in auth', () => {
    const v3 = buildUpstreamRequest({
        url: '/3/configuration?api_key=&language=zh-CN',
        headers: { authorization: '', 'x-zora-token': 'any-value' },
    });
    assert.match(v3.path, /^\/3\/configuration\?language=zh-CN&api_key=[0-9a-f]{32}$/);
    assert.equal(v3.headers.authorization, undefined);

    const v4 = buildUpstreamRequest({
        url: '/4/list/1?api_key=',
        headers: { authorization: '   ', 'x-zora-token': 'any-value' },
    });
    assert.equal(v4.path, '/4/list/1');
    assert.match(v4.headers.authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
});

test('v4 uses the built-in v4 Bearer token when x-zora-token is present with any value', () => {
    for (const value of ['', 'anything', 'false']) {
        const route = buildUpstreamRequest({
            url: '/4/list/1?language=zh-CN',
            headers: { 'x-zora-token': value },
        });
        assert.equal(route.error, undefined);
        assert.equal(route.path, '/4/list/1?language=zh-CN');
        assert.match(route.headers.authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
        assert.equal(route.headers['x-zora-token'], undefined);
    }
});

test('v4 caller Authorization is forwarded unchanged and does not require x-zora-token', () => {
    const route = buildUpstreamRequest({
        url: '/4/list/1',
        headers: { authorization: 'Bearer caller-token' },
    });
    assert.equal(route.path, '/4/list/1');
    assert.equal(route.headers.authorization, 'Bearer caller-token');
});

test('v4 caller api_key is forwarded unchanged and suppresses the built-in Bearer token', () => {
    const route = buildUpstreamRequest({
        url: '/4/list/1?api_key=caller-key',
        headers: {},
    });
    assert.equal(route.path, '/4/list/1?api_key=caller-key');
    assert.equal(route.headers.authorization, undefined);
});

test('x-zora-token is stripped even when the caller supplied a key', () => {
    const route = buildUpstreamRequest({
        url: '/4/list/1?api_key=caller-key',
        headers: { 'x-zora-token': 'any-value', authorization: 'Bearer caller-token' },
    });
    assert.equal(route.headers['x-zora-token'], undefined);
    assert.equal(route.headers.authorization, 'Bearer caller-token');
});

test('non-v3/v4 paths are forwarded untouched', () => {
    const route = buildUpstreamRequest({
        url: '/not-a-version/configuration?language=zh-CN',
        headers: {},
    });
    assert.equal(route.error, undefined);
    assert.equal(route.path, '/not-a-version/configuration?language=zh-CN');
    assert.equal(route.headers.authorization, undefined);
});

test('request bodies are serialized for TMDB JSON and form endpoints', () => {
    assert.deepEqual(
        JSON.parse(serializeBody({ name: 'test' }, 'application/json; charset=utf-8').toString('utf8')),
        { name: 'test' },
    );
    assert.equal(
        serializeBody({ name: 'a b', list: '1' }, 'application/x-www-form-urlencoded').toString('utf8'),
        'name=a%20b&list=1',
    );
    assert.equal(serializeBody('raw', 'text/plain').toString('utf8'), 'raw');
});

test('Vercel rewrites support both Zora image bases and keep the API catch-all last', () => {
    const config = require('../vercel.json');
    const rewrites = config.rewrites;
    const imageSources = new Set(
        rewrites
            .filter((rule) => rule.destination.startsWith('https://image.tmdb.org/t/p/'))
            .map((rule) => rule.source),
    );

    assert.equal(imageSources.has('/img/t/p/:path*'), true);
    assert.equal(imageSources.has('/t/p/:path*'), true);
    assert.equal(rewrites[rewrites.length - 1].source, '/:path*');
    assert.equal(rewrites[rewrites.length - 1].destination, '/api/tmdb.js');
});
