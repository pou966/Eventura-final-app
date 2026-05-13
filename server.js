// Simple static server for Eventura.
// Run: node server.js

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT ? Number(process.env.PORT) : 5173;
const ROOT = __dirname;
const STATIC_ROOTS = [ROOT, path.join(ROOT, "Eventura")];
const DB_PATH = path.join(ROOT, "eventura-db.json");
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
const DATABASE_SSL = process.env.DATABASE_SSL === "true";
let pgPool = null;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml; charset=utf-8",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const clean = decoded.replaceAll("\\", "/");
  const candidates = STATIC_ROOTS.map((root) => {
    const normalized = path.normalize(path.join(root, clean));
    return normalized.startsWith(root) ? normalized : null;
  }).filter(Boolean);
  return candidates;
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req, callback) {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 10_000_000) req.destroy();
  });
  req.on("end", () => {
    try {
      callback(null, body ? JSON.parse(body) : {});
    } catch (err) {
      callback(err);
    }
  });
}

function getPgPool() {
  if (!DATABASE_URL) return null;
  if (pgPool) return pgPool;
  try {
    const { Pool } = require("pg");
    pgPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_SSL ? { rejectUnauthorized: false } : undefined
    });
    return pgPool;
  } catch {
    return null;
  }
}

async function ensureDatabaseTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eventura_state (
      key TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

function readState(callback) {
  const pool = getPgPool();
  if (pool) {
    ensureDatabaseTable(pool)
      .then(() => pool.query("SELECT data FROM eventura_state WHERE key = $1", ["main"]))
      .then((result) => callback(null, result.rows[0] ? result.rows[0].data : null))
      .catch((err) => callback(err));
    return;
  }

  fs.readFile(DB_PATH, "utf8", (err, data) => {
    if (err) return callback(null, null);
    try {
      callback(null, JSON.parse(data));
    } catch (parseErr) {
      callback(parseErr);
    }
  });
}

function writeState(state, callback) {
  const pool = getPgPool();
  if (pool) {
    ensureDatabaseTable(pool)
      .then(() =>
        pool.query(
          `
            INSERT INTO eventura_state (key, data, updated_at)
            VALUES ($1, $2::jsonb, NOW())
            ON CONFLICT (key)
            DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()
          `,
          ["main", JSON.stringify(state)]
        )
      )
      .then(() => callback(null))
      .catch((err) => callback(err));
    return;
  }

  fs.writeFile(DB_PATH, JSON.stringify(state), "utf8", callback);
}

function publicState(state) {
  const clean = { ...(state || {}) };
  delete clean.authUsers;
  delete clean.sessions;
  clean.users = (Array.isArray(clean.users) ? clean.users : []).map((user) => {
    const publicUser = { ...user };
    delete publicUser.passwordHash;
    delete publicUser.passwordSalt;
    return publicUser;
  });
  return clean;
}

function makeTicketCode(eventId, tickets) {
  const suffix = String(eventId || "party").slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, "X");
  const used = new Set((tickets || []).map((ticket) => ticket.code));
  let code = "";

  do {
    code = `EV-${suffix}-${crypto.randomBytes(6).toString("base64url").toUpperCase()}`;
  } while (used.has(code));

  return code;
}

function ticketKey(ticket) {
  return ticket.code || `${ticket.eventId}:${ticket.userId}`;
}

function makeUsername(value) {
  const cleaned = String(value || "guest")
    .toLowerCase()
    .replace(/@.*/, "")
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 24);
  return cleaned || `guest.${crypto.randomBytes(2).toString("hex")}`;
}

function normalizeUser(user) {
  return {
    ...user,
    username: user.username || makeUsername(user.name || user.contact),
    contact: String(user.contact || user.email || "").trim().toLowerCase(),
    provider: user.provider || "google",
    attended: Number(user.attended || 0)
  };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 32, "sha256").toString("hex");
  return { salt, hash };
}

function verifyPassword(password, authUser) {
  if (!authUser || !authUser.passwordSalt || !authUser.passwordHash) return false;
  const { hash } = hashPassword(password, authUser.passwordSalt);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(authUser.passwordHash, "hex"));
}

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const session = { token, userId, createdAt: Date.now(), lastSeenAt: Date.now() };
  db.sessions = Array.isArray(db.sessions) ? db.sessions : [];
  db.sessions.push(session);
  if (db.sessions.length > 200) db.sessions = db.sessions.slice(-200);
  return session;
}

function mergeById(currentItems, nextItems, normalizer = (item) => item) {
  const merged = new Map();
  (Array.isArray(currentItems) ? currentItems : []).forEach((item) => {
    if (item && item.id) merged.set(item.id, normalizer(item));
  });
  (Array.isArray(nextItems) ? nextItems : []).forEach((item) => {
    if (item && item.id) merged.set(item.id, normalizer({ ...(merged.get(item.id) || {}), ...item }));
  });
  return Array.from(merged.values());
}

function normalizeInviteList(list) {
  return {
    ...list,
    memberIds: Array.isArray(list.memberIds) ? Array.from(new Set(list.memberIds)) : []
  };
}

function normalizeEvent(event) {
  return {
    ...event,
    capacity: Number(event.capacity || 150),
    inviteCode: event.inviteCode || makeUsername(event.name || event.id)
  };
}

function mergeState(existing, incoming) {
  const current = existing || {};
  const next = incoming || {};
  const mergedTickets = new Map();

  (Array.isArray(current.tickets) ? current.tickets : []).forEach((ticket) => {
    mergedTickets.set(ticketKey(ticket), ticket);
  });
  (Array.isArray(next.tickets) ? next.tickets : []).forEach((ticket) => {
    const key = ticketKey(ticket);
    mergedTickets.set(key, { ...(mergedTickets.get(key) || {}), ...ticket });
  });

  return {
    users: mergeById(current.users, next.users, normalizeUser),
    events: mergeById(current.events, next.events, normalizeEvent),
    tickets: Array.from(mergedTickets.values()),
    inviteLists: mergeById(current.inviteLists, next.inviteLists, normalizeInviteList),
    announcements: mergeById(current.announcements, next.announcements),
    scanLogs: mergeById(current.scanLogs, next.scanLogs),
    staffIds: Array.from(new Set([...(Array.isArray(current.staffIds) ? current.staffIds : []), ...(Array.isArray(next.staffIds) ? next.staffIds : [])])),
    authUsers: Array.isArray(current.authUsers) ? current.authUsers : [],
    sessions: Array.isArray(current.sessions) ? current.sessions : []
  };
}

const server = http.createServer((req, res) => {
  if (!req.url) return send(res, 400, { "Content-Type": MIME[".txt"] }, "Bad request");

  if (req.url.startsWith("/api/state") && req.method === "GET") {
    readState((err, state) => {
      if (err || !state) return send(res, 200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" }, "null");
      send(res, 200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" }, JSON.stringify(publicState(state)));
    });
    return;
  }

  if (req.url.startsWith("/api/state") && req.method === "POST") {
    readBody(req, (err, incomingState) => {
      if (err) return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false }));
      readState((readErr, existingState) => {
        if (readErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false }));
        const state = mergeState(existingState, incomingState);
        writeState(state, (writeErr) => {
          if (writeErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false }));
          send(res, 200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" }, JSON.stringify({ ok: true, state: publicState(state) }));
        });
      });
    });
    return;
  }

  if (req.url.startsWith("/api/signin") && req.method === "POST") {
    readBody(req, (err, body) => {
      if (err) return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad JSON" }));

      readState((readErr, existingState) => {
        if (readErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad state" }));

        const db = mergeState(existingState, {});
        const email = String(body.email || body.contact || "").trim().toLowerCase();
        const name = String(body.name || "").trim();
        const username = makeUsername(body.username || email || name);
        const password = String(body.password || "");

        if (!email || !email.includes("@")) {
          return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Valid email required" }));
        }
        if (password.length < 6) {
          return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Password must be at least 6 characters" }));
        }

        let user = db.users.find((item) => String(item.contact || "").toLowerCase() === email);
        db.authUsers = Array.isArray(db.authUsers) ? db.authUsers : [];
        let authUser = db.authUsers.find((item) => item.email === email);

        if (authUser && !verifyPassword(password, authUser)) {
          return send(res, 401, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Wrong email or password" }));
        }

        if (user) {
          user.name = name || user.name;
          user.username = username || user.username;
          user.contact = email;
          user.provider = "email";
        } else {
          user = normalizeUser({
            id: `user-${crypto.randomBytes(6).toString("hex")}`,
            name: name || email.split("@")[0],
            username,
            contact: email,
            provider: "email",
            attended: 0
          });
          db.users.push(user);
        }

        if (!authUser) {
          const passwordHash = hashPassword(password);
          authUser = {
            userId: user.id,
            email,
            passwordSalt: passwordHash.salt,
            passwordHash: passwordHash.hash,
            createdAt: Date.now()
          };
          db.authUsers.push(authUser);
        }

        const session = createSession(db, user.id);

        writeState(db, (writeErr) => {
          if (writeErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Could not save user" }));
          send(res, 200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" }, JSON.stringify({ ok: true, state: publicState(db), user, token: session.token }));
        });
      });
    });
    return;
  }

  if (req.url.startsWith("/api/session") && req.method === "POST") {
    readBody(req, (err, body) => {
      if (err) return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad JSON" }));
      readState((readErr, existingState) => {
        if (readErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad state" }));
        const db = mergeState(existingState, {});
        const token = String(body.token || "");
        const session = (db.sessions || []).find((item) => item.token === token);
        if (!session) return send(res, 401, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Invalid session" }));
        session.lastSeenAt = Date.now();
        const user = db.users.find((item) => item.id === session.userId);
        writeState(db, (writeErr) => {
          if (writeErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Could not save session" }));
          send(res, 200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" }, JSON.stringify({ ok: true, state: publicState(db), user }));
        });
      });
    });
    return;
  }

  if (req.url.startsWith("/api/tickets") && req.method === "POST") {
    readBody(req, (bodyErr, body) => {
      if (bodyErr) return send(res, 400, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad JSON" }));

      readState((readErr, state) => {
        if (readErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Bad state" }));

        const db = mergeState(state, {});
        db.users = Array.isArray(db.users) ? db.users.map(normalizeUser) : [];
        db.events = Array.isArray(db.events) ? db.events : [];
        db.tickets = Array.isArray(db.tickets) ? db.tickets : [];
        db.inviteLists = Array.isArray(db.inviteLists) ? db.inviteLists : [];
        db.scanLogs = Array.isArray(db.scanLogs) ? db.scanLogs : [];
        db.staffIds = Array.isArray(db.staffIds) ? db.staffIds : [];

        const event = db.events.find((item) => item.id === body.eventId);
        const user = db.users.find((item) => item.id === body.userId);
        if (!event || !user) {
          return send(res, 404, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Event or user not found" }));
        }

        let ticket = db.tickets.find((item) => item.eventId === event.id && item.userId === user.id);
        if (!ticket) {
          const sold = db.tickets.filter((item) => item.eventId === event.id).length;
          if (Number(event.capacity || 0) > 0 && sold >= Number(event.capacity || 0)) {
            return send(res, 409, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Sold out" }));
          }
          const discount = user.attended > 0 && user.attended % 6 === 0 ? 100 : 0;
          ticket = {
            eventId: event.id,
            userId: user.id,
            code: makeTicketCode(event.id, db.tickets),
            name: user.name,
            contact: user.contact,
            price: Math.max(0, Number(event.price || 0) - discount),
            createdAt: Date.now(),
            checkedIn: false,
            issuedBy: "server"
          };
          db.tickets.push(ticket);
          user.attended = Number(user.attended || 0) + 1;
        }

        writeState(db, (writeErr) => {
          if (writeErr) return send(res, 500, { "Content-Type": MIME[".json"] }, JSON.stringify({ ok: false, error: "Could not save ticket" }));
          send(
            res,
            200,
            { "Content-Type": MIME[".json"], "Cache-Control": "no-store" },
            JSON.stringify({ ok: true, state: publicState(db), ticket })
          );
        });
      });
    });
    return;
  }

  const candidates = safePath(req.url === "/" ? "/index.html" : req.url);
  if (!candidates || !candidates.length) return send(res, 403, { "Content-Type": MIME[".txt"] }, "Forbidden");
  if (candidates.some((candidate) => ["eventura-db.json", "velvet-pass-db.json"].includes(path.basename(candidate)))) {
    return send(res, 403, { "Content-Type": MIME[".txt"] }, "Forbidden");
  }

  function serveCandidate(index) {
    let filePath = candidates[index];
    if (!filePath) return send(res, 404, { "Content-Type": MIME[".txt"] }, "Not found");

    fs.stat(filePath, (err, stat) => {
      if (err) return serveCandidate(index + 1);
    if (stat.isDirectory()) filePath = path.join(filePath, "index.html");

    fs.readFile(filePath, (err2, data) => {
      if (err2) return serveCandidate(index + 1);
      const ext = path.extname(filePath).toLowerCase();
      const type = MIME[ext] || "application/octet-stream";
      send(res, 200, { "Content-Type": type, "Cache-Control": "no-store" }, data);
    });
    });
  }

  serveCandidate(0);
});

server.listen(PORT, "0.0.0.0", () => {
  // eslint-disable-next-line no-console
  console.log(`Eventura running at http://localhost:${PORT}`);
});
