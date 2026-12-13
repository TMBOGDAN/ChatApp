# ChatApp

A learning project for desktop messaging: a C++17 / Qt 6 client communicates with a Node.js WebSocket server backed by PostgreSQL. It demonstrates a client–server UI, JSON messages, friend requests, and conversation history. It is not ready for production use.

## Features

- Register and sign in with an email and password.
- Search for users, send and respond to friend requests, and list friends.
- Exchange messages through a WebSocket connection and load conversation history.
- Persist each message to PostgreSQL before delivering it to the conversation participants.
- Authenticate each WebSocket connection and store salted scrypt password hashes.

## Tech stack and structure

- `ChatApp/`: Qt Widgets desktop client, with `src/`, `headers/`, and Qt Designer `ui/` forms. `ChatApp/CMakeLists.txt` requires Qt 6 Core, Widgets, and WebSockets.
- `AppServer/server.js`: Node.js server using `ws` and `pg`; defaults to `ws://127.0.0.1:8080`.
- `AppServer/schema.sql`: PostgreSQL tables for accounts, friendships, and messages, derived from the current server queries.
- `AppServer/package.json` and `package-lock.json`: server dependencies.

## Local setup

1. Install PostgreSQL, Node.js 20+, CMake 3.16+, a C++17 compiler, and Qt 6.5+ with Core, Widgets, WebSockets, and Test.
2. Create an empty PostgreSQL database, then apply `AppServer/schema.sql` with `psql -d YOUR_DATABASE -f AppServer/schema.sql`. The script creates tables and indexes; it does not create an account or a database.
3. Set `PGUSER`, `PGPASSWORD`, and `PGDATABASE` in the server process environment. `PGHOST` defaults to `localhost` and `PGPORT` to `5432`. Do not commit a real `.env` file.
4. In `AppServer/`, run `npm ci` and `npm start`. Startup checks the database, ensures friendships are unique in both directions, and upgrades legacy plaintext passwords to salted scrypt hashes before accepting connections. Back up an existing database before upgrading. Existing passwords continue to work. If duplicate friendship pairs already exist, startup fails with a unique-index error; review and resolve those duplicates before restarting.
5. Open `ChatApp/CMakeLists.txt` in Qt Creator with a compatible Qt kit, build, and run. Alternatively, run `cmake -S ChatApp -B ChatApp/build` followed by `cmake --build ChatApp/build`. Start the server before signing in.

For a custom server address, set `CHATAPP_SERVER_URL` in the desktop client's environment. Set `HOST` and `PORT` in the server environment to override its listen address. On Windows, add your Qt kit's `bin` directory to `PATH` when launching the executable or running tests outside Qt Creator. Visual Studio builds use `cmake --build ChatApp/build --config Release`; executables are in `ChatApp/build/Release/`.

`AppServer/schema.sql` is the authoritative schema for a new database. The root `db` file is a historical dump with different column limits and extra tables; do not apply both files to the same database.

## WebSocket protocol

The server accepts JSON messages with a `type` property. Implemented types include `register`, `login`, `logout`, `friend request`, `get_friend_requests`, `friend request response`, `get_friends`, `message`, `get_messages`, and `save_session`. See `AppServer/server.js` for payloads and responses; this is a WebSocket protocol, not an HTTP REST API. All operations except registration and login require an authenticated socket. The server derives the acting user from that session; conversation access requires an accepted friendship.

Messages are delivered only to authenticated sockets belonging to the sender or receiver, including the sender after persistence succeeds. `messages_list` includes `friendUser`, the echoed `requestId`, and stable message IDs so the desktop client can correlate history and avoid duplicates. `friends_changed` and `friend_requests_changed` trigger list refreshes. `save_session` remains compatible but does not insert messages again, because every delivered message is already saved.

## Tests

Run `cd AppServer` then `npm ci` and `npm test`. Tests use real WebSocket connections and an in-memory PostgreSQL engine (PGlite), covering registration, password migration, authorization, friend requests, private delivery, write failures, concurrent requests, logout, and history across server restarts. To run the same suite against PostgreSQL, set `TEST_DATABASE_URL` to a **dedicated empty test database**; the suite creates tables and truncates its account, friendship, and message data between tests.

After building the desktop client, run `ctest --test-dir ChatApp/build --output-on-failure` (add `-C Release` for Visual Studio). Qt tests exercise the protocol, response signals, one-request acceptance, history correlation, duplicate suppression, plain-text rendering, and server-confirmed outgoing messages. Use `-DBUILD_TESTING=OFF` to build only the app. GitHub Actions runs the server suite with both PGlite and PostgreSQL, the dependency audit, and the Windows Qt build and tests.

## Security and limitations

The default server binds to loopback for local development. Passwords are hashed with scrypt (`N=131072`, `r=8`, `p=1`, random 16-byte salts). Payload sizes, text lengths, and per-socket pending requests are bounded. This is still a learning project: internet deployment needs TLS (`wss://`), account-level rate limits, operational monitoring, and a deployment configuration. Conversation history is currently loaded in full; large deployments need pagination.

Generated Qt builds, local Qt Creator settings, `.env` files, and `node_modules/` are ignored. Earlier Git commits may still contain generated files.
