import { createServer } from "node:http";
import { createReadStream, mkdirSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicRoot = resolve(root, "public");
const port = Number(process.env.PORT ?? 3000);
const secureCookie = process.env.NODE_ENV === "production";

mkdirSync(resolve(root, "data"), { recursive: true });
const database = new DatabaseSync(resolve(root, "data/chat.sqlite"));
database.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    nickname TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    user_id TEXT,
    sender_name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS messages_room_time ON messages(room_id, created_at);
`);

const roomCount = database.prepare("SELECT COUNT(*) AS count FROM rooms").get().count;
if (roomCount === 0) {
  const insertRoom = database.prepare("INSERT INTO rooms (id, name, description, created_by) VALUES (?, ?, ?, ?)");
  for (const [name, description] of [
    ["the-lobby", "A little space for everyone"],
    ["design-club", "Ideas, inspiration, and WIPs"],
    ["music-room", "What are you listening to?"],
    ["weekend-plans", "Make the most of your days off"],
  ]) {
    insertRoom.run(randomUUID(), name, description, "system");
  }
}

const sessions = new Map();
const eventClients = new Set();
const colors = ["#d9b8ff", "#ffcbad", "#a9d9c2", "#f7b7c8", "#b9d1ff", "#f3d37e"];

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function readSession(request) {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("bako_session="));
  const token = cookie?.slice("bako_session=".length);
  return token ? sessions.get(token) : undefined;
}

function setSession(response, user) {
  const token = randomBytes(32).toString("base64url");
  sessions.set(token, user);
  response.setHeader("Set-Cookie", `bako_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secureCookie ? "; Secure" : ""}`);
}

function clearSession(request, response) {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("bako_session="));
  const token = cookie?.slice("bako_session=".length);
  if (token) sessions.delete(token);
  response.setHeader("Set-Cookie", "bako_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

async function readJson(request) {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw Object.assign(new Error("Send JSON with this request."), { status: 415 });
  }
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 10_000) throw Object.assign(new Error("Request is too large."), { status: 413 });
  }
  try {
    return JSON.parse(raw || "{}");
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function userView(user) {
  return { id: user.id, name: user.name, email: user.email ?? null, color: user.color };
}

function roomList() {
  return database.prepare(`
    SELECT r.id, r.name, r.description, r.created_at AS createdAt,
      (SELECT body FROM messages WHERE room_id = r.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS lastMessage,
      (SELECT created_at FROM messages WHERE room_id = r.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS lastMessageAt,
      (SELECT COUNT(*) FROM messages WHERE room_id = r.id) AS messageCount
    FROM rooms r ORDER BY COALESCE(lastMessageAt, r.created_at) DESC, r.name COLLATE NOCASE
  `).all();
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of eventClients) {
    if (!client.response.write(payload)) {
      eventClients.delete(client);
      client.response.end();
    }
  }
}

function presenceCount() {
  return new Set([...eventClients].map((client) => client.user.id)).size;
}

function passwordHash(password, salt) {
  return scryptSync(password, salt, 64).toString("hex");
}

function sameHash(a, b) {
  const first = Buffer.from(a, "hex");
  const second = Buffer.from(b, "hex");
  return first.length === second.length && timingSafeEqual(first, second);
}

function staticFile(request, response, pathname) {
  const requested = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const path = resolve(publicRoot, `.${requested}`);
  if (!path.startsWith(`${publicRoot}${sep}`)) {
    json(response, 403, { error: "Not allowed." });
    return;
  }
  createReadStream(path)
    .on("error", () => json(response, 404, { error: "Not found." }))
    .on("open", () => response.writeHead(200, {
      "Content-Type": ({
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
      })[extname(path)] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    }))
    .pipe(response);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
  const pathname = url.pathname;
  try {
    if (pathname.startsWith("/api/")) {
      if (request.method === "GET" && pathname === "/api/session") {
        return json(response, 200, { user: readSession(request) ? userView(readSession(request)) : null });
      }

      if (request.method === "POST" && pathname === "/api/auth/register") {
        const body = await readJson(request);
        const email = cleanText(body.email, 254).toLowerCase();
        const name = cleanText(body.name, 32);
        const password = typeof body.password === "string" ? body.password : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || password.length < 8 || password.length > 200) {
          return json(response, 400, { error: "Use a valid email, a display name, and a password of at least 8 characters." });
        }
        if (database.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
          return json(response, 409, { error: "An account with that email already exists." });
        }
        const id = randomUUID();
        const salt = randomBytes(16).toString("hex");
        database.prepare("INSERT INTO users (id, email, nickname, password_salt, password_hash) VALUES (?, ?, ?, ?, ?)")
          .run(id, email, name, salt, passwordHash(password, salt));
        const user = { id, name, email, color: colors[Math.floor(Math.random() * colors.length)] };
        setSession(response, user);
        return json(response, 201, { user: userView(user) });
      }

      if (request.method === "POST" && pathname === "/api/auth/login") {
        const body = await readJson(request);
        const email = cleanText(body.email, 254).toLowerCase();
        const password = typeof body.password === "string" ? body.password : "";
        const account = database.prepare("SELECT * FROM users WHERE email = ?").get(email);
        const suppliedHash = passwordHash(password, account?.password_salt ?? randomBytes(16).toString("hex"));
        if (!account || !sameHash(suppliedHash, account.password_hash)) {
          return json(response, 401, { error: "Email or password is incorrect." });
        }
        const user = { id: account.id, name: account.nickname, email: account.email, color: colors[Math.floor(Math.random() * colors.length)] };
        setSession(response, user);
        return json(response, 200, { user: userView(user) });
      }

      if (request.method === "POST" && pathname === "/api/auth/guest") {
        const body = await readJson(request);
        const name = cleanText(body.name, 32);
        if (name.length < 2) return json(response, 400, { error: "Your display name needs at least 2 characters." });
        const user = { id: `guest-${randomUUID()}`, name, email: null, color: colors[Math.floor(Math.random() * colors.length)] };
        setSession(response, user);
        return json(response, 200, { user: userView(user) });
      }

      if (request.method === "POST" && pathname === "/api/auth/logout") {
        clearSession(request, response);
        return json(response, 200, { ok: true });
      }

      const user = readSession(request);
      if (!user) return json(response, 401, { error: "Please sign in to continue." });

      if (request.method === "GET" && pathname === "/api/rooms") {
        return json(response, 200, { rooms: roomList() });
      }

      if (request.method === "POST" && pathname === "/api/rooms") {
        const body = await readJson(request);
        const name = cleanText(body.name, 32).replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase();
        const description = cleanText(body.description, 120);
        if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) {
          return json(response, 400, { error: "Room names must be 3–32 letters, numbers, or hyphens." });
        }
        const id = randomUUID();
        try {
          database.prepare("INSERT INTO rooms (id, name, description, created_by) VALUES (?, ?, ?, ?)")
            .run(id, name, description, user.id);
        } catch (error) {
          if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return json(response, 409, { error: "That room already exists." });
          throw error;
        }
        const room = database.prepare("SELECT id, name, description, created_at AS createdAt, NULL AS lastMessage, NULL AS lastMessageAt, 0 AS messageCount FROM rooms WHERE id = ?").get(id);
        broadcast("rooms", { rooms: roomList() });
        return json(response, 201, { room });
      }

      const messagesMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
      if (request.method === "GET" && messagesMatch) {
        const roomId = decodeURIComponent(messagesMatch[1]);
        const room = database.prepare("SELECT id FROM rooms WHERE id = ?").get(roomId);
        if (!room) return json(response, 404, { error: "Room not found." });
        const after = Number(url.searchParams.get("after") ?? 0);
        const messages = database.prepare(`
          SELECT rowid AS cursor, id, room_id AS roomId, user_id AS userId, sender_name AS senderName, body, created_at AS createdAt
          FROM messages WHERE room_id = ? AND rowid > ? ORDER BY rowid DESC LIMIT 100
        `).all(roomId, Number.isFinite(after) ? after : 0).reverse();
        return json(response, 200, { messages });
      }

      if (request.method === "POST" && messagesMatch) {
        const roomId = decodeURIComponent(messagesMatch[1]);
        if (!database.prepare("SELECT 1 FROM rooms WHERE id = ?").get(roomId)) return json(response, 404, { error: "Room not found." });
        const body = await readJson(request);
        const text = cleanText(body.body, 2000);
        if (!text) return json(response, 400, { error: "Write a message before sending." });
        const id = randomUUID();
        database.prepare("INSERT INTO messages (id, room_id, user_id, sender_name, body) VALUES (?, ?, ?, ?, ?)")
          .run(id, roomId, user.id, user.name, text);
        const message = database.prepare(`
          SELECT rowid AS cursor, id, room_id AS roomId, user_id AS userId, sender_name AS senderName, body, created_at AS createdAt
          FROM messages WHERE id = ?
        `).get(id);
        broadcast("message", { message });
        broadcast("rooms", { rooms: roomList() });
        return json(response, 201, { message });
      }

      if (request.method === "GET" && pathname === "/api/events") {
        response.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        response.write(`event: presence\ndata: ${JSON.stringify({ count: presenceCount() + 1 })}\n\n`);
        const client = { user, response };
        eventClients.add(client);
        broadcast("presence", { count: presenceCount() });
        const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 25_000);
        response.on("close", () => {
          clearInterval(heartbeat);
          eventClients.delete(client);
          broadcast("presence", { count: presenceCount() });
        });
        return;
      }

      return json(response, 404, { error: "Not found." });
    }
    if (request.method === "GET") return staticFile(request, response, pathname);
    return json(response, 405, { error: "Method not allowed." });
  } catch (error) {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    console.error(error);
    json(response, error.status ?? 500, { error: error.status ? error.message : "Something went wrong." });
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Bako Chat is ready at http://localhost:${port}`);
});
