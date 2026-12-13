const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);
const options = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const hashPattern = /^scrypt\$v1\$([a-f0-9]{32})\$([a-f0-9]{128})$/;

async function hashPassword(password) {
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64, options);
    return `scrypt$v1$${salt}$${key.toString('hex')}`;
}

async function verifyPassword(password, hash) {
    const match = typeof hash === 'string' && hash.match(hashPattern);
    if (!match) return false;
    const key = await derive(password, match[1], 64, options);
    return timingSafeEqual(key, Buffer.from(match[2], 'hex'));
}

async function migratePasswords(pool) {
    const result = await pool.query('SELECT id, password_hash FROM account');
    let migrated = 0;
    for (const account of result.rows) {
        if (hashPattern.test(account.password_hash)) continue;
        const hash = await hashPassword(account.password_hash);
        await pool.query('UPDATE account SET password_hash = $1 WHERE id = $2 AND password_hash = $3',
            [hash, account.id, account.password_hash]);
        migrated++;
    }
    return migrated;
}

module.exports = { hashPassword, verifyPassword, migratePasswords };
