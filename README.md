# ChatApp

A desktop chat app built with **C++ / Qt**, **Node.js**, and **PostgreSQL**.

## Features

- Create an account and sign in.
- Send, accept, and reject friend requests.
- Chat with friends in real time and view saved messages.
- Store passwords securely with salted hashes.

## Requirements

- Qt 6.5+ with Core, Widgets, WebSockets, and Test
- CMake 3.16+ and a C++17 compiler
- Node.js 20+ and npm
- PostgreSQL

## Run locally

1. Clone the repository and open its folder.
2. Set `PGUSER`, `PGPASSWORD`, and `PGDATABASE` in your terminal environment. Use `chatapp` as the database name below. The default database host is `localhost` and port is `5432`.
3. Create the database and tables:

   ```sh
   createdb chatapp
   psql -d chatapp -f AppServer/schema.sql
   ```

4. Install dependencies and start the server:

   ```sh
   npm --prefix AppServer ci
   npm --prefix AppServer start
   ```

5. Open `ChatApp/CMakeLists.txt` in Qt Creator, select a compatible Qt kit, then build and run.

The client connects to `ws://127.0.0.1:8080`. Set `CHATAPP_SERVER_URL` to use another address.

When upgrading an existing database, back it up first. The server automatically upgrades old plaintext passwords. For a new database, use `AppServer/schema.sql`; the root `db` file is an older dump.

## Tests

```sh
npm --prefix AppServer test
```

GitHub Actions also runs the PostgreSQL tests and builds and tests the Windows Qt client.

This is a learning project intended for local use.
