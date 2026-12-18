const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const rooms = new Map();
const sockets = new Set();
const MAP_W = 900, MAP_H = 600;

const MAPS = {
  classic: {
    label: "經典競技場",
    obstacles: [
      { x: 175, y: 105, w: 115, h: 65 }, { x: 610, y: 105, w: 115, h: 65 },
      { x: 175, y: 430, w: 115, h: 65 }, { x: 610, y: 430, w: 115, h: 65 },
      { x: 390, y: 75, w: 120, h: 45 }, { x: 390, y: 480, w: 120, h: 45 },
      { x: 390, y: 255, w: 120, h: 90 }
    ]
  },
  warehouse: {
    label: "倉庫迷宮",
    obstacles: [
      { x: 130, y: 95, w: 180, h: 42 }, { x: 590, y: 95, w: 180, h: 42 },
      { x: 130, y: 463, w: 180, h: 42 }, { x: 590, y: 463, w: 180, h: 42 },
      { x: 245, y: 205, w: 75, h: 190 }, { x: 580, y: 205, w: 75, h: 190 },
      { x: 390, y: 80, w: 120, h: 65 }, { x: 390, y: 455, w: 120, h: 65 }
    ]
  }
};

const WEAPONS = {
  pistol:  { label: "手槍", damage: 22, speed: 560, cooldown: 360, ammo: 18, reload: 900, spread: 0.035, pellets: 1, color: "#ffd166" },
  shotgun: { label: "散彈槍", damage: 13, speed: 430, cooldown: 850, ammo: 6, reload: 1200, spread: 0.30, pellets: 6, color: "#ff8c42" },
  rifle:   { label: "步槍", damage: 14, speed: 650, cooldown: 145, ammo: 36, reload: 1400, spread: 0.07, pellets: 1, color: "#7bdff2" },
  sniper:  { label: "狙擊槍", damage: 58, speed: 900, cooldown: 1100, ammo: 5, reload: 1500, spread: 0.008, pellets: 1, color: "#cdb4db" }
};
const WEAPON_KEYS = Object.keys(WEAPONS);
const COLORS = ["#ff595e", "#1982c4", "#8ac926", "#ffca3a"];

const globalSettings = {
  maxPlayers: 4,
  durationSeconds: 180,
  respawn: false,
  map: "classic",
  weaponDamage: Object.fromEntries(WEAPON_KEYS.map(k => [k, WEAPONS[k].damage])),
  weaponDrops: ["shotgun", "rifle", "sniper", "rifle", "shotgun", "pistol"]
};

function cloneSettings() {
  return JSON.parse(JSON.stringify(globalSettings));
}
function cleanName(value) {
  return String(value || "玩家").replace(/[<>]/g, "").trim().slice(0, 10) || "玩家";
}
function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function code6() {
  let code;
  do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(code));
  return code;
}
function safeNumber(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}
function sanitizeHostSettings(input = {}) {
  const defaults = cloneSettings();
  const allowedDrops = Array.isArray(input.weaponDrops)
    ? input.weaponDrops.filter(k => WEAPON_KEYS.includes(k)) : defaults.weaponDrops;
  return {
    maxPlayers: Math.min(defaults.maxPlayers, safeNumber(input.maxPlayers, 2, 4, defaults.maxPlayers)),
    durationSeconds: safeNumber(input.durationSeconds, 60, 600, defaults.durationSeconds),
    respawn: typeof input.respawn === "boolean" ? input.respawn : defaults.respawn,
    map: MAPS[input.map] ? input.map : defaults.map,
    weaponDamage: defaults.weaponDamage,
    weaponDrops: allowedDrops.length ? allowedDrops : defaults.weaponDrops
  };
}
function sanitizeAdminSettings(input = {}) {
  const next = cloneSettings();
  next.maxPlayers = safeNumber(input.maxPlayers, 2, 4, next.maxPlayers);
  next.durationSeconds = safeNumber(input.durationSeconds, 60, 600, next.durationSeconds);
  next.respawn = !!input.respawn;
  next.map = MAPS[input.map] ? input.map : next.map;
  if (input.weaponDamage && typeof input.weaponDamage === "object") {
    for (const key of WEAPON_KEYS) next.weaponDamage[key] = safeNumber(input.weaponDamage[key], 1, 200, next.weaponDamage[key]);
  }
  if (Array.isArray(input.weaponDrops)) {
    const drops = input.weaponDrops.filter(k => WEAPON_KEYS.includes(k));
    next.weaponDrops = drops.length ? drops : ["pistol"];
  }
  return next;
}
function newPickups(room) {
  const types = room.settings.weaponDrops.length ? room.settings.weaponDrops : ["pistol"];
  const spots = [[110, 300], [790, 300], [450, 175], [450, 425], [320, 300], [580, 300]];
  return spots.map((p, i) => ({
    id: crypto.randomUUID(), x: p[0], y: p[1],
    weapon: types[i % types.length], active: true, respawnAt: 0
  }));
}
function playerSummary(room) {
  return [...room.players.values()].map(p => ({ id: p.id, name: p.name, team: p.team, color: p.color, ready: true }));
}
function lobbyState(room) {
  for (const p of room.players.values()) {
    send(p.ws, {
      type: "lobby", code: room.code, hostId: room.hostId, mode: room.mode,
      players: playerSummary(room), settings: room.settings
    });
  }
}
function makePlayer(ws, name, index) {
  const spawns = [[95, 95], [805, 95], [95, 505], [805, 505]];
  const spawn = spawns[index % 4];
  return {
    id: crypto.randomUUID(), ws, name: cleanName(name),
    x: spawn[0], y: spawn[1], hp: 100, alive: true,
    team: index % 2, color: COLORS[index % 4], weapon: "pistol", ammo: WEAPONS.pistol.ammo,
    cooldown: 0, reloadTimer: 0,
    input: { mx: 0, my: 0, aim: 0, fire: false, reload: false, interact: false },
    prevInteract: false, invuln: 1200, kills: 0, respawnAt: 0
  };
}
function joinRoom(ws, room, name) {
  if (room.players.size >= room.settings.maxPlayers) return send(ws, { type: "error", message: `房間已滿，最多 ${room.settings.maxPlayers} 位玩家。` });
  if (room.started) return send(ws, { type: "error", message: "遊戲已經開始，請加入其他房間。" });
  const p = makePlayer(ws, name, room.players.size);
  room.players.set(p.id, p);
  ws.playerId = p.id;
  ws.roomCode = room.code;
  send(ws, { type: "joined", id: p.id, code: room.code });
  lobbyState(room);
}
function startGame(room) {
  room.started = true;
  room.bullets = [];
  room.pickups = newPickups(room);
  room.winner = null;
  room.over = false;
  room.remainingMs = room.settings.durationSeconds * 1000;
  let i = 0;
  const spawns = [[95, 95], [805, 95], [95, 505], [805, 505]];
  for (const p of room.players.values()) {
    p.x = spawns[i % 4][0]; p.y = spawns[i % 4][1]; p.hp = 100; p.alive = true;
    p.weapon = "pistol"; p.ammo = WEAPONS.pistol.ammo;
    p.cooldown = 0; p.reloadTimer = 0; p.invuln = 1500; p.kills = 0; p.respawnAt = 0;
    p.input = { mx: 0, my: 0, aim: 0, fire: false, reload: false, interact: false };
    i++;
  }
}
function circleRect(cx, cy, r, rect) {
  const px = Math.max(rect.x, Math.min(cx, rect.x + rect.w));
  const py = Math.max(rect.y, Math.min(cy, rect.y + rect.h));
  const dx = cx - px, dy = cy - py;
  return dx * dx + dy * dy < r * r;
}
function blocked(room, x, y, r) {
  if (x < r || y < r || x > MAP_W - r || y > MAP_H - r) return true;
  return room.obstacles.some(o => circleRect(x, y, r, o));
}
function weaponDef(room, weapon) {
  const base = WEAPONS[weapon];
  return { ...base, damage: room.settings.weaponDamage[weapon] || base.damage };
}
function spawnBullet(room, p, angle, weapon) {
  const def = weaponDef(room, weapon);
  const a = angle + (Math.random() - 0.5) * def.spread;
  room.bullets.push({
    id: crypto.randomUUID(), owner: p.id, team: p.team,
    x: p.x + Math.cos(a) * 22, y: p.y + Math.sin(a) * 22,
    vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
    damage: def.damage, life: 1100, color: def.color
  });
}
function finishByScore(room) {
  const players = [...room.players.values()];
  if (room.mode === "ffa") {
    players.sort((a, b) => b.kills - a.kills || b.hp - a.hp);
    const top = players[0];
    room.winner = top ? { label: `${top.name} 獲得第一名！` } : { label: "平手！" };
  } else {
    const scores = [0, 0];
    for (const p of players) scores[p.team] += p.kills;
    room.winner = scores[0] === scores[1] ? { label: "平手！" } : { label: `隊伍 ${scores[0] > scores[1] ? 1 : 2} 獲勝！` };
  }
  room.over = true;
}
function maybeEnd(room) {
  if (room.settings.respawn) return;
  const alive = [...room.players.values()].filter(p => p.alive);
  if (room.mode === "ffa" && alive.length <= 1) {
    room.over = true;
    room.winner = alive[0] ? { label: alive[0].name + " 獲得第一名！" } : { label: "平手！" };
  } else if (room.mode === "teams" && new Set(alive.map(p => p.team)).size <= 1) {
    room.over = true;
    room.winner = alive.length ? { label: "隊伍 " + (alive[0].team + 1) + " 獲勝！" } : { label: "平手！" };
  }
}
function tickRoom(room, dt) {
  if (!room.started || room.over) return;
  const now = Date.now();
  room.remainingMs = Math.max(0, room.remainingMs - dt);
  if (room.remainingMs <= 0) { finishByScore(room); return; }

  for (const p of room.players.values()) {
    if (!p.alive) {
      if (room.settings.respawn && p.respawnAt && now >= p.respawnAt) {
        const index = [...room.players.keys()].indexOf(p.id);
        const spawns = [[95, 95], [805, 95], [95, 505], [805, 505]];
        p.x = spawns[index % 4][0]; p.y = spawns[index % 4][1];
        p.hp = 100; p.alive = true; p.respawnAt = 0; p.invuln = 1500;
      }
      continue;
    }
    p.cooldown = Math.max(0, p.cooldown - dt);
    p.invuln = Math.max(0, p.invuln - dt);
    const def = weaponDef(room, p.weapon);
    if (p.input.reload && p.reloadTimer <= 0 && p.ammo < def.ammo) p.reloadTimer = def.reload;
    if (p.reloadTimer > 0) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) p.ammo = def.ammo;
    }
    const len = Math.hypot(p.input.mx, p.input.my) || 1;
    const mx = p.input.mx / len, my = p.input.my / len;
    const speed = 220;
    const nx = p.x + mx * speed * dt / 1000;
    const ny = p.y + my * speed * dt / 1000;
    if (!blocked(room, nx, p.y, 18)) p.x = nx;
    if (!blocked(room, p.x, ny, 18)) p.y = ny;

    if (p.input.interact && !p.prevInteract) {
      const pick = room.pickups.find(k => k.active && Math.hypot(k.x - p.x, k.y - p.y) < 52);
      if (pick) {
        p.weapon = pick.weapon;
        p.ammo = WEAPONS[p.weapon].ammo;
        pick.active = false;
        pick.respawnAt = now + 7000;
      }
    }
    p.prevInteract = p.input.interact;
    if (p.input.fire && p.cooldown <= 0 && p.reloadTimer <= 0 && p.ammo > 0) {
      const weapon = weaponDef(room, p.weapon);
      for (let n = 0; n < weapon.pellets; n++) spawnBullet(room, p, p.input.aim, p.weapon);
      p.ammo--;
      p.cooldown = weapon.cooldown;
    }
  }

  for (const k of room.pickups) if (!k.active && now >= k.respawnAt) k.active = true;
  const nextBullets = [];
  for (const b of room.bullets) {
    b.x += b.vx * dt / 1000; b.y += b.vy * dt / 1000; b.life -= dt;
    if (b.life <= 0 || b.x < 0 || b.y < 0 || b.x > MAP_W || b.y > MAP_H ||
        room.obstacles.some(o => b.x > o.x && b.x < o.x + o.w && b.y > o.y && b.y < o.y + o.h)) continue;
    let hit = false;
    for (const p of room.players.values()) {
      if (!p.alive || p.id === b.owner || (room.mode === "teams" && p.team === b.team) || p.invuln > 0) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < 21) {
        p.hp -= b.damage; hit = true;
        if (p.hp <= 0) {
          p.hp = 0; p.alive = false;
          p.respawnAt = room.settings.respawn ? now + 3000 : 0;
          const killer = room.players.get(b.owner); if (killer) killer.kills++;
        }
        break;
      }
    }
    if (!hit) nextBullets.push(b);
  }
  room.bullets = nextBullets;
  maybeEnd(room);
}
function publicState(room) {
  return {
    type: "state", mode: room.mode, started: room.started, over: room.over, winner: room.winner,
    settings: room.settings, remainingSeconds: Math.ceil(room.remainingMs / 1000),
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, x: p.x, y: p.y, hp: p.hp, alive: p.alive,
      team: p.team, color: p.color, weapon: p.weapon, ammo: p.ammo,
      reload: p.reloadTimer > 0, kills: p.kills, invuln: p.invuln > 0
    })),
    bullets: room.bullets.map(b => ({ x: b.x, y: b.y, color: b.color })),
    pickups: room.pickups.map(k => ({ x: k.x, y: k.y, weapon: k.weapon, active: k.active })),
    obstacles: room.obstacles
  };
}
function broadcast(room) {
  const state = JSON.stringify(publicState(room));
  for (const p of room.players.values()) if (p.ws.readyState === WebSocket.OPEN) p.ws.send(state);
}
function constantTimeEqual(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

const server = http.createServer((req, res) => {
  let pathname = decodeURIComponent((req.url || "/").split("?")[0]);
  if (pathname === "/") pathname = "/index.html";
  const file = path.join(ROOT, pathname.replace(/^\/+/, ""));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const ext = path.extname(file);
    const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });
wss.on("connection", ws => {
  sockets.add(ws);
  ws.adminAttempts = 0;
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "config_request") {
      return send(ws, { type: "public_config", settings: {
        maxPlayers: globalSettings.maxPlayers, durationSeconds: globalSettings.durationSeconds,
        respawn: globalSettings.respawn, map: globalSettings.map, weaponDrops: globalSettings.weaponDrops
      } });
    }
    if (msg.type === "admin_login") {
      const configured = process.env.ADMIN_PASSWORD;
      if (!configured) return send(ws, { type: "admin_error", message: "尚未設定管理員密碼。請先到 Render → Environment 新增 ADMIN_PASSWORD。" });
      ws.adminAttempts++;
      if (ws.adminAttempts > 6 || !constantTimeEqual(msg.password || "", configured)) {
        return send(ws, { type: "admin_error", message: "管理員密碼錯誤，或登入次數過多。" });
      }
      ws.isAdmin = true;
      return send(ws, { type: "admin_settings", settings: cloneSettings() });
    }
    if (msg.type === "admin_update") {
      if (!ws.isAdmin) return send(ws, { type: "admin_error", message: "請先登入管理員帳號。" });
      Object.assign(globalSettings, sanitizeAdminSettings(msg.settings || {}));
      for (const client of sockets) {
        send(client, { type: "public_config", settings: {
          maxPlayers: globalSettings.maxPlayers, durationSeconds: globalSettings.durationSeconds,
          respawn: globalSettings.respawn, map: globalSettings.map, weaponDrops: globalSettings.weaponDrops
        } });
        if (client.isAdmin) send(client, { type: "admin_settings", settings: cloneSettings(), saved: true });
      }
      return;
    }

    if (msg.type === "create") {
      const settings = sanitizeHostSettings(msg.settings || {});
      const code = code6();
      const room = {
        code, hostId: null, mode: msg.mode === "teams" ? "teams" : "ffa",
        settings, obstacles: MAPS[settings.map].obstacles,
        players: new Map(), started: false, over: false, bullets: [], pickups: [], remainingMs: settings.durationSeconds * 1000
      };
      rooms.set(code, room);
      joinRoom(ws, room, msg.name);
      room.hostId = ws.playerId;
      lobbyState(room);
      return;
    }
    if (msg.type === "join") {
      const room = rooms.get(String(msg.code || "").trim());
      if (!room) return send(ws, { type: "error", message: "找不到這個房間，請確認房間代碼。" });
      joinRoom(ws, room, msg.name);
      return;
    }

    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const player = room.players.get(ws.playerId);
    if (!player) return;
    if (msg.type === "start" || msg.type === "rematch") {
      if (player.id !== room.hostId) return send(ws, { type: "error", message: "只有房主可以開始遊戲。" });
      if (room.players.size < 2) return send(ws, { type: "error", message: "至少需要 2 位玩家才能開始。" });
      startGame(room);
      lobbyState(room);
      return;
    }
    if (msg.type === "input" && room.started && !room.over && player.alive) {
      const i = msg.input || {};
      player.input.mx = Math.max(-1, Math.min(1, Number(i.mx) || 0));
      player.input.my = Math.max(-1, Math.min(1, Number(i.my) || 0));
      player.input.aim = Number.isFinite(i.aim) ? i.aim : 0;
      player.input.fire = !!i.fire; player.input.reload = !!i.reload; player.input.interact = !!i.interact;
    }
  });
  ws.on("close", () => {
    sockets.delete(ws);
    const room = rooms.get(ws.roomCode);
    if (!room) return;
    room.players.delete(ws.playerId);
    if (room.players.size === 0) rooms.delete(room.code);
    else {
      if (room.hostId === ws.playerId) room.hostId = room.players.keys().next().value;
      lobbyState(room);
    }
  });
});

let last = Date.now();
setInterval(() => {
  const now = Date.now(); const dt = Math.min(50, now - last); last = now;
  for (const room of rooms.values()) { tickRoom(room, dt); if (room.started) broadcast(room); }
}, 1000 / 30);

server.listen(PORT, "0.0.0.0", () => console.log(`我要第一名 幹 is running on port ${PORT}`));
