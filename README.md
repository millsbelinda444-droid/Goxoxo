# Bako Chat

A small, self-hosted, real-time chat app with public rooms, guest entry, and email/password accounts.

## Run locally

Requires Node.js 22.5 or newer. No npm dependencies are needed.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). Set `PORT` to use a different port. The SQLite database is created at `data/chat.sqlite` and persists rooms, accounts, and messages across restarts. Sessions are held in memory, so users sign in again after a server restart. In production, set `NODE_ENV=production` to enable the secure session cookie and serve the app over HTTPS.

Guests can chat without creating an account; their messages persist like account messages. Anyone who can reach the server can join public rooms, read their history, and create rooms.
