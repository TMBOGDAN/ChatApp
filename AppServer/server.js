const WebSocket = require('ws');
const { Pool } = require('pg');
const { hashPassword, verifyPassword, migratePasswords } = require('./passwords');

const responseTypes = {
    login: 'login_result', register: 'register',
    'friend request': 'friend request result',
    get_friend_requests: 'get_friend_requests_result',
    'friend request response': 'friend_request_response_result',
    get_friends: 'get_friends_result', get_messages: 'messages_list',
    message: 'message_result', save_session: 'save_session_result', logout: 'logout_result',
};

function send(ws, data) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function requireText(value, name, maxLength) {
    if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
        throw new Error(`Invalid ${name}`);
    }
    return value;
}

function createChatServer({ pool, port = 8080, host = '127.0.0.1', logger = console }) {
    const wss = new WebSocket.Server({ port, host, maxPayload: 64 * 1024 });

    function notify(usernames, data) {
        for (const client of wss.clients) {
            if (client.user && usernames.includes(client.user.username)) send(client, data);
        }
    }

    async function requireFriend(user, username) {
        requireText(username, 'friend username', 64);
        const result = await pool.query(`
            SELECT ac.id FROM account ac JOIN friendships fr
              ON (fr.requester_id = $1 AND fr.receiver_id = ac.id)
              OR (fr.receiver_id = $1 AND fr.requester_id = ac.id)
            WHERE ac.username = $2 AND fr.status = 'accepted'`, [user.id, username]);
        if (!result.rows.length) throw new Error('You can only chat with accepted friends');
    }

    async function handle(ws, raw) {
        let data;
        try {
            data = JSON.parse(raw.toString());
        } catch {
            send(ws, { type: 'error', success: false, message: 'Invalid JSON message' });
            return;
        }
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.type !== 'string' ||
            !Object.hasOwn(responseTypes, data.type)) {
            send(ws, { type: 'error', success: false, message: 'Unknown message type' });
            return;
        }
        const reply = (success, message, extra = {}) => send(ws, {
            type: responseTypes[data.type], success, message,
            ...(data.type === 'get_messages' ? { friendUser: data.friendUser, requestId: data.requestId } : {}),
            ...(data.type === 'message' ? { receiver_username: data.receiver_username } : {}), ...extra,
        });
        try {
            if (data.type === 'register') {
                const email = requireText(data.email, 'email', 254).trim();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid email');
                const username = requireText(data.username, 'username', 64).trim();
                const password = requireText(data.password, 'password', 1024);
                const passwordHash = await hashPassword(password);
                try {
                    await pool.query('INSERT INTO account (email, username, password_hash) VALUES ($1, $2, $3)',
                        [email, username, passwordHash]);
                } catch (error) {
                    if (error.code === '23505') {
                        reply(false, 'Email or username already in use');
                        return;
                    }
                    throw error;
                }
                reply(true, 'Account created successfully');
                return;
            }
            if (data.type === 'login') {
                ws.user = null;
                const email = requireText(data.email, 'email', 254).trim();
                const password = requireText(data.password, 'password', 1024);
                const result = await pool.query('SELECT * FROM account WHERE email = $1', [email]);
                const user = result.rows[0];
                if (!user || !await verifyPassword(password, user.password_hash)) {
                    reply(false, 'Incorrect email or password');
                    return;
                }
                ws.user = { id: Number(user.id), username: user.username, email: user.email };
                reply(true, 'Login successful', { user: ws.user });
                return;
            }
            if (!ws.user) throw new Error('Please log in first');
            const user = ws.user;
            // Claimed identities are never used to authorize a request.
            for (const field of ['sender_user', 'sender_username', 'myUser', 'responder_username']) {
                if (data[field] !== undefined && data[field] !== user.username) {
                    throw new Error('User does not match the authenticated session');
                }
            }
            if (data.user_id !== undefined && String(data.user_id) !== String(user.id)) {
                throw new Error('User does not match the authenticated session');
            }
            if (data.type === 'logout') {
                ws.user = null;
                reply(true, 'Logged out');
            } else if (data.type === 'friend request') {
                const receiver = requireText(data.receiver_user, 'receiver username', 64);
                const result = await pool.query('SELECT id FROM account WHERE username = $1', [receiver]);
                if (!result.rows.length) throw new Error('Receiver not found');
                const receiverId = result.rows[0].id;
                if (String(receiverId) === String(user.id)) throw new Error('You cannot add yourself');
                const existing = await pool.query(`SELECT 1 FROM friendships
                    WHERE (requester_id = $1 AND receiver_id = $2)
                       OR (requester_id = $2 AND receiver_id = $1)`, [user.id, receiverId]);
                if (existing.rows.length) throw new Error('Friend request already exists');
                try {
                    await pool.query(`INSERT INTO friendships
                        (requester_id, receiver_id, status, user1accepted, user2accepted)
                        VALUES ($1, $2, 'pending', true, false)`, [user.id, receiverId]);
                } catch (error) {
                    if (error.code === '23505') throw new Error('Friend request already exists');
                    throw error;
                }
                reply(true, 'Friend request sent');
                notify([receiver], { type: 'friend_requests_changed' });
            } else if (data.type === 'get_friend_requests') {
                const result = await pool.query(`SELECT fr.requester_id, ac.username
                    FROM friendships fr JOIN account ac ON fr.requester_id = ac.id
                    WHERE fr.receiver_id = $1 AND fr.status = 'pending'`, [user.id]);
                reply(true, 'Friend requests loaded', { friend_requests: result.rows });
            } else if (data.type === 'friend request response') {
                const requester = requireText(data.requester_username, 'requester username', 64);
                if (typeof data.accepted !== 'boolean') throw new Error('Invalid friend request response');
                const result = await pool.query('SELECT id FROM account WHERE username = $1', [requester]);
                if (!result.rows.length) throw new Error('Requester not found');
                const params = [result.rows[0].id, user.id];
                const changed = data.accepted
                    ? await pool.query(`UPDATE friendships SET status = 'accepted',
                        user1accepted = true, user2accepted = true
                        WHERE requester_id = $1 AND receiver_id = $2 AND status = 'pending'`, params)
                    : await pool.query(`DELETE FROM friendships
                        WHERE requester_id = $1 AND receiver_id = $2 AND status = 'pending'`, params);
                if (!changed.rowCount) throw new Error('Friend request not found');
                reply(true, data.accepted ? 'Friend request accepted' : 'Friend request rejected');
                notify([user.username], { type: 'friend_requests_changed' });
                if (data.accepted) notify([requester, user.username], { type: 'friends_changed' });
            } else if (data.type === 'get_friends') {
                const result = await pool.query(`SELECT ac.username FROM account ac JOIN friendships fr
                    ON (fr.requester_id = $1 AND fr.receiver_id = ac.id)
                    OR (fr.receiver_id = $1 AND fr.requester_id = ac.id)
                    WHERE fr.status = 'accepted' ORDER BY ac.username`, [user.id]);
                reply(true, 'Friends loaded', { friends: result.rows.map(row => row.username) });
            } else if (data.type === 'message') {
                const receiver = requireText(data.receiver_username, 'receiver username', 64);
                const content = requireText(data.text, 'message text', 4096);
                await requireFriend(user, receiver);
                // Persist before delivery, so disconnects and restarts cannot lose acknowledged messages.
                const result = await pool.query(`INSERT INTO messages (sender_user, receiver_user, content)
                    VALUES ($1, $2, $3) RETURNING id, sender_user, receiver_user, content, sent_at`,
                    [user.username, receiver, content]);
                notify([user.username, receiver], { type: 'message', ...result.rows[0] });
            } else if (data.type === 'get_messages') {
                await requireFriend(user, data.friendUser);
                const result = await pool.query(`SELECT id, sender_user, receiver_user, content, sent_at
                    FROM messages WHERE (sender_user = $1 AND receiver_user = $2)
                       OR (sender_user = $2 AND receiver_user = $1) ORDER BY sent_at, id`,
                    [user.username, data.friendUser]);
                reply(true, 'Messages loaded', { friendUser: data.friendUser, messages: result.rows });
            } else if (data.type === 'save_session') {
                await requireFriend(user, data.friendUser);
                reply(true, 'Messages are already saved');
            }
        } catch (error) {
            if (error.code || error.severity) {
                logger.error('Database operation failed', error);
                reply(false, 'Server error');
            } else {
                reply(false, error.message);
            }
        }
    }

    wss.on('connection', ws => {
        ws.user = null;
        let queue = Promise.resolve();
        let pending = 0;
        ws.on('error', error => logger.error('WebSocket error', error));
        ws.on('message', raw => {
            if (++pending > 32) {
                ws.close(1013, 'Too many pending requests');
                return;
            }
            // Login/logout and writes from one socket are processed in arrival order.
            queue = queue.then(() => {
                if (ws.readyState === WebSocket.OPEN) return handle(ws, raw);
            }).catch(error => logger.error('Request failed', error)).finally(() => { pending--; });
        });
    });
    return wss;
}

async function start() {
    const pool = new Pool({
        user: process.env.PGUSER, host: process.env.PGHOST || 'localhost',
        database: process.env.PGDATABASE, password: process.env.PGPASSWORD,
        port: Number(process.env.PGPORT || 5432),
    });
    pool.on('error', error => console.error('PostgreSQL connection error', error));
    try {
        await pool.query('SELECT 1 FROM account LIMIT 1');
        await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair_idx
            ON friendships (LEAST(requester_id, receiver_id), GREATEST(requester_id, receiver_id))`);
        const migrated = await migratePasswords(pool);
        if (migrated) console.log(`Migrated ${migrated} legacy password(s)`);
        const wss = createChatServer({ pool, port: Number(process.env.PORT || 8080),
            host: process.env.HOST || '127.0.0.1' });
        wss.on('listening', () => console.log(`WebSocket server listening on port ${wss.address().port}`));
        wss.on('error', async error => {
            console.error('WebSocket server failed', error);
            await pool.end();
            process.exitCode = 1;
        });
        const shutdown = () => {
            for (const client of wss.clients) client.terminate();
            wss.close(() => pool.end());
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
    } catch (error) {
        console.error('Server startup failed. Check PostgreSQL settings and apply schema.sql.', error);
        await pool.end();
        process.exitCode = 1;
    }
}

if (require.main === module) start();
module.exports = { createChatServer };
