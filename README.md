# Bako Chat

A small, self-hosted, real-time chat app with public rooms, guest entry, and email/password accounts.

## Run locally

Requires Node.js 22.5 or newer. No npm dependencies are needed.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). Set `PORT` to use a different port. The SQLite database is created at `data/chat.sqlite` and persists rooms, accounts, and messages across restarts. Sessions are held in memory, so users sign in again after a server restart. In production, set `NODE_ENV=production` to enable the secure session cookie and serve the app over HTTPS.

Guests can chat without creating an account; their messages persist like account messages. Anyone who can reach the server can join public rooms, read their history, and create rooms.

## Publish on Render

The repository includes a Render Blueprint in `render.yaml`.

1. Sign in to [Render](https://render.com/) and connect your GitHub account.
2. Choose **New + → Blueprint** and select `millsbelinda444-droid/Goxoxo`.
3. Confirm the `goxoxo-chat` web service and choose **Apply**.
4. When the deployment finishes, open its `onrender.com` URL and create a guest name or account.

The free web service can take about a minute to wake after inactivity. Its filesystem is temporary, so SQLite chat history and accounts can be lost when Render restarts or redeploys the service. Sessions are in memory and require signing in again after a restart. Use persistent storage and a persistent database before relying on this app for important chat history.
