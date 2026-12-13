const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const WebSocket = require('ws');
const { PGlite } = require('@electric-sql/pglite');
const { Pool } = require('pg');
const { createChatServer } = require('../server');
const { hashPassword, verifyPassword, migratePasswords } = require('../passwords');

let db;
let passwordHash;
const pool = { async query(sql, params) {
    const result = await db.query(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.affectedRows ?? result.rows.length };
} };

before(async () => {
    if (process.env.TEST_DATABASE_URL) {
        db = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
        db.exec = sql => db.query(sql);
        db.close = () => db.end();
    } else {
        db = new PGlite();
    }
    await db.exec(readFileSync(require.resolve('../schema.sql'), 'utf8'));
    passwordHash = await hashPassword('test-password');
});

beforeEach(async () => {
    await db.exec('TRUNCATE messages, friendships, account RESTART IDENTITY CASCADE');
    for (const name of ['alice', 'bob', 'eve']) {
        await pool.query('INSERT INTO account (email, username, password_hash) VALUES ($1, $2, $3)',
            [`${name}@example.com`, name, passwordHash]);
    }
});
after(async () => { await db.close(); });

async function server(t, selectedPool = pool) {
    const wss = createChatServer({ pool: selectedPool, port: 0, logger: { error() {} } });
    await once(wss, 'listening');
    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        for (const client of wss.clients) client.terminate();
        await new Promise(resolve => wss.close(resolve));
    };
    t.after(close);
    return { url: `ws://127.0.0.1:${wss.address().port}`, close };
}

async function client(t, url, username) {
    const ws = new WebSocket(url);
    const inbox = [];
    const seen = [];
    const waiters = [];
    ws.on('message', raw => {
        const message = JSON.parse(raw);
        seen.push(message);
        const index = waiters.findIndex(waiter => waiter.type === message.type);
        if (index < 0) inbox.push(message);
        else {
            const waiter = waiters.splice(index, 1)[0];
            clearTimeout(waiter.timer);
            waiter.resolve(message);
        }
    });
    t.after(() => ws.terminate());
    await once(ws, 'open');
    const api = {
        ws, seen,
        take(type) {
            const index = inbox.findIndex(message => message.type === type);
            if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
            return new Promise((resolve, reject) => {
                const waiter = { type, resolve };
                waiter.timer = setTimeout(() => {
                    waiters.splice(waiters.indexOf(waiter), 1);
                    reject(new Error(`Timed out waiting for ${type}`));
                }, 10000);
                waiters.push(waiter);
            });
        },
        request(data, type) {
            ws.send(JSON.stringify(data));
            return this.take(type);
        },
    };
    if (username) {
        const login = await api.request({ type: 'login', email: `${username}@example.com`,
            password: 'test-password' }, 'login_result');
        assert.equal(login.success, true);
    }
    return api;
}

async function befriend(alice, bob) {
    assert.equal((await alice.request({ type: 'friend request', sender_user: 'alice',
        receiver_user: 'bob' }, 'friend request result')).success, true);
    assert.equal((await bob.request({ type: 'friend request response', requester_username: 'alice',
        responder_username: 'bob', accepted: true }, 'friend_request_response_result')).success, true);
}

test('registration hashes passwords, rejects duplicates, and authenticates a socket', async t => {
    const { url } = await server(t);
    const user = await client(t, url);
    const account = { type: 'register', email: 'new@example.com', username: 'new', password: 'secret' };
    assert.equal((await user.request(account, 'register')).success, true);
    const stored = (await pool.query('SELECT password_hash FROM account WHERE username = $1', ['new'])).rows[0];
    assert.notEqual(stored.password_hash, account.password);
    assert.equal(await verifyPassword('secret', stored.password_hash), true);
    assert.equal((await user.request(account, 'register')).success, false);
    assert.equal((await user.request({ type: 'login', email: account.email, password: 'wrong' }, 'login_result')).success, false);
    const login = await user.request({ type: 'login', email: account.email, password: 'secret' }, 'login_result');
    assert.equal(login.success, true);
    assert.equal(login.user.username, 'new');
    assert.equal(login.user.password_hash, undefined);
});

test('legacy password migration is salted, preserves login, and is idempotent', async () => {
    await pool.query('INSERT INTO account (email, username, password_hash) VALUES ($1, $2, $3)',
        ['legacy@example.com', 'legacy', 'old-password']);
    assert.equal(await migratePasswords(pool), 1);
    assert.equal(await migratePasswords(pool), 0);
    const hash = (await pool.query('SELECT password_hash FROM account WHERE username = $1', ['legacy'])).rows[0].password_hash;
    assert.equal(await verifyPassword('old-password', hash), true);
    assert.equal(await verifyPassword('wrong', hash), false);
    assert.equal(await verifyPassword('old-password', 'old-password'), false);
    assert.notEqual(await hashPassword('old-password'), hash);
});

test('invalid input and unauthenticated operations return errors without crashing', async t => {
    const { url } = await server(t);
    const user = await client(t, url);
    for (const raw of ['{', 'null', '[]', '{}', '{"type":"unknown"}', '{"type":{}}']) {
        user.ws.send(raw);
        assert.equal((await user.take('error')).success, false);
    }
    for (const [type, response] of [
        ['get_friends', 'get_friends_result'], ['get_friend_requests', 'get_friend_requests_result'],
        ['friend request', 'friend request result'], ['friend request response', 'friend_request_response_result'],
        ['message', 'message_result'], ['get_messages', 'messages_list'], ['save_session', 'save_session_result'],
    ]) {
        assert.equal((await user.request({ type }, response)).success, false);
    }
    for (const data of [
        { type: 'register', email: 'bad', username: 'new', password: 'pw' },
        { type: 'register', email: 'new@example.com', username: {}, password: 'pw' },
        { type: 'register', email: 'new@example.com', username: 'new', password: 'x'.repeat(1025) },
    ]) assert.equal((await user.request(data, 'register')).success, false);
});

test('friend requests can be listed, accepted, rejected, and retried after rejection', async t => {
    const { url } = await server(t);
    const alice = await client(t, url, 'alice');
    const bob = await client(t, url, 'bob');
    for (const receiver of ['alice', 'missing']) {
        assert.equal((await alice.request({ type: 'friend request', receiver_user: receiver }, 'friend request result')).success, false);
    }
    assert.equal((await alice.request({ type: 'friend request', receiver_user: 'bob' }, 'friend request result')).success, true);
    await bob.take('friend_requests_changed');
    const pending = await bob.request({ type: 'get_friend_requests', user_id: 2 }, 'get_friend_requests_result');
    assert.equal(pending.friend_requests[0].username, 'alice');
    assert.equal((await bob.request({ type: 'friend request', receiver_user: 'alice' }, 'friend request result')).success, false);
    assert.equal((await bob.request({ type: 'friend request response', requester_username: 'alice', accepted: false }, 'friend_request_response_result')).success, true);
    assert.deepEqual((await bob.request({ type: 'get_friend_requests' }, 'get_friend_requests_result')).friend_requests, []);
    await befriend(alice, bob);
    await alice.take('friends_changed');
    assert.deepEqual((await alice.request({ type: 'get_friends' }, 'get_friends_result')).friends, ['bob']);
    assert.deepEqual((await bob.request({ type: 'get_friends' }, 'get_friends_result')).friends, ['alice']);
    assert.equal((await bob.request({ type: 'friend request response', requester_username: 'alice', accepted: true }, 'friend_request_response_result')).success, false);
});

test('identity spoofing, non-friend conversations, and outgoing-request acceptance are rejected', async t => {
    const { url } = await server(t);
    const alice = await client(t, url, 'alice');
    assert.equal((await alice.request({ type: 'get_friend_requests', user_id: 2 }, 'get_friend_requests_result')).success, false);
    assert.equal((await alice.request({ type: 'friend request', sender_user: 'eve', receiver_user: 'bob' }, 'friend request result')).success, false);
    assert.equal((await alice.request({ type: 'message', sender_username: 'eve', receiver_username: 'bob', text: 'forged' }, 'message_result')).success, false);
    assert.equal((await alice.request({ type: 'message', receiver_username: 'bob', text: 'unwanted' }, 'message_result')).success, false);
    assert.equal((await alice.request({ type: 'get_messages', friendUser: 'bob' }, 'messages_list')).success, false);
    await alice.request({ type: 'friend request', receiver_user: 'bob' }, 'friend request result');
    assert.equal((await alice.request({ type: 'friend request response', requester_username: 'alice', responder_username: 'bob', accepted: true }, 'friend_request_response_result')).success, false);
    assert.equal((await alice.request({ type: 'friend request response', requester_username: 'bob', accepted: true }, 'friend_request_response_result')).success, false);
});

test('messages are private, persisted before delivery, and survive a server restart without save_session', async t => {
    const first = await server(t);
    const alice = await client(t, first.url, 'alice');
    const bob = await client(t, first.url, 'bob');
    const eve = await client(t, first.url, 'eve');
    const anonymous = await client(t, first.url);
    await befriend(alice, bob);
    // History must remain available when a new message arrives before get_messages.
    await pool.query("INSERT INTO messages (sender_user, receiver_user, content) VALUES ('bob', 'alice', 'old')");
    alice.ws.send(JSON.stringify({ type: 'message', receiver_username: 'bob', text: '<b>private</b>' }));
    const sent = await alice.take('message');
    assert.deepEqual(await bob.take('message'), sent);
    assert.equal(sent.content, '<b>private</b>');
    assert.equal((await pool.query('SELECT * FROM messages')).rows.length, 2);
    await eve.request({ type: 'get_friends' }, 'get_friends_result');
    assert.equal(eve.seen.some(message => message.type === 'message'), false);
    assert.equal(anonymous.seen.some(message => message.type === 'message'), false);
    assert.equal((await eve.request({ type: 'get_messages', myUser: 'alice', friendUser: 'bob' }, 'messages_list')).success, false);
    for (let i = 0; i < 2; i++) {
        assert.equal((await alice.request({ type: 'save_session', friendUser: 'bob' }, 'save_session_result')).success, true);
    }
    await first.close();
    const second = await server(t);
    const reconnected = await client(t, second.url, 'bob');
    const history = await reconnected.request({ type: 'get_messages', friendUser: 'alice', requestId: 'history-bob' }, 'messages_list');
    assert.equal(history.friendUser, 'alice');
    assert.equal(history.requestId, 'history-bob');
    assert.deepEqual(history.messages.map(message => message.content), ['old', '<b>private</b>']);
    assert.equal(history.messages[1].id, sent.id);
});

test('failed writes are reported and never delivered; invalid message bodies are rejected', async t => {
    const faulty = { query(sql, params) {
        if (sql.startsWith('INSERT INTO messages')) return Promise.reject(Object.assign(new Error('private database details'), { code: '08006' }));
        return pool.query(sql, params);
    } };
    const { url } = await server(t, faulty);
    const alice = await client(t, url, 'alice');
    const bob = await client(t, url, 'bob');
    await befriend(alice, bob);
    for (const text of ['', '   ', null, {}, 'x'.repeat(4097), 'database failure']) {
        const result = await alice.request({ type: 'message', receiver_username: 'bob', text }, 'message_result');
        assert.equal(result.success, false);
        assert.equal(result.message.includes('private database details'), false);
    }
    assert.equal(bob.seen.some(message => message.type === 'message'), false);
    assert.deepEqual((await pool.query('SELECT * FROM messages')).rows, []);
});

test('concurrent reciprocal friend requests leave one row', async t => {
    const { url } = await server(t);
    const alice = await client(t, url, 'alice');
    const bob = await client(t, url, 'bob');
    const results = await Promise.all([
        alice.request({ type: 'friend request', receiver_user: 'bob' }, 'friend request result'),
        bob.request({ type: 'friend request', receiver_user: 'alice' }, 'friend request result'),
    ]);
    assert.equal(results.filter(result => result.success).length, 1);
    assert.equal((await pool.query('SELECT * FROM friendships')).rows.length, 1);
});

test('queued login, logout and failed relogin cannot retain another session', async t => {
    const { url } = await server(t);
    const alice = await client(t, url);
    alice.ws.send(JSON.stringify({ type: 'login', email: 'alice@example.com', password: 'test-password' }));
    alice.ws.send(JSON.stringify({ type: 'get_friends' }));
    assert.equal((await alice.take('login_result')).success, true);
    assert.equal((await alice.take('get_friends_result')).success, true);
    assert.equal((await alice.request({ type: 'logout' }, 'logout_result')).success, true);
    assert.equal((await alice.request({ type: 'get_friends' }, 'get_friends_result')).success, false);
    await alice.request({ type: 'login', email: 'alice@example.com', password: 'test-password' }, 'login_result');
    await alice.request({ type: 'login', email: 'bob@example.com', password: 'wrong' }, 'login_result');
    assert.equal((await alice.request({ type: 'get_friends' }, 'get_friends_result')).success, false);
});
