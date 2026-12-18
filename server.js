const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const rooms = new Map();

const MAP_W = 900, MAP_H = 600;
const OBSTACLES = [
  { x: 175, y: 105, w: 115, h: 65 },
  { x: 610, y: 105, w: 115, h: 65 },
  { x: 175, y: 430, w: 115, h: 65 },
  { x: 610, y: 430, w: 115, h: 65 },
  { x: 390, y: 75, w: 120, h: 45 },
  { x: 390, y: 480, w: 120, h: 45 },
  { x: 390, y: 255, w: 120, h: 90 }
];

const WEAPONS = {
  pistol:  { label: "手槍", damage: 22, speed: 560, cooldown: 360, ammo: 18, reload: 900, spread: 0.035, pellets: 1, color: "#ffd166" },
  shotgun: { label: "散彈槍", damage: 13, speed: 430, cooldown: 850, ammo: 6, reload: 1200, spread: 0.30, pellets: 6, color: "#ff8c42" },
  rifle:   { label: "步槍", damage: 14, speed: 650, cooldown: 145, ammo: 36, reload: 1400, spread: 0.07, pellets: 1, color: "#7bdff2" },
  sniper:  { label: "狙擊槍", damage: 58, speed: 900, cooldown: 1100, ammo: 5, reload: 1500, spread: 0.008, pellets: 1, color: "#cdb4db" }
};

const COLORS = ["#ff595e", "#1982c4", "#8ac926", "#ffca3a"];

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
function newPickups() {
  const types = ["shotgun", "rifle", "sniper", "rifle", "shotgun", "pistol"];
  const spots = [
    [110, 300], [790, 300], [450, 175], [450, 425], [320, 300], [580, 300]
  ];
  return spots.map((p, i) => ({
    id: crypto.randomUUID(), x: p[0], y: p[1],
    weapon: types[i], active: true, respawnAt: 0
  }));
}
function playerSummary(room) {
  return [...room.players.values()].map(p => ({
    id: p.id, name: p.name, team: p.team, color: p.color, ready: true
  }));
}
function lobbyState(room) {
  for (const p of room.players.values()) {
    send(p.ws, {
      type: "lobby",
      code: room.code,
      hostId: room.hostId,
      mode: room.mode,
      players: playerSummary(room)
    });
  }
}
function makePlayer(ws, name, index) {
  const spawns = [[95, 95], [805, 95], [95, 505], [805, 505]];
  const spawn = spawns[index % 4];
  return {
    id: crypto.randomUUID(), ws, name: cleanName(name),
    x: spawn[0], y: spawn[1], hp: 100, alive: true,
    team: index % 2, color: COLORS[index % 4],
    weapon: "pistol", ammo: WEAPONS.pistol.ammo,
    cooldown: 0, reloadTimer: 0, input: { mx: 0, my: 0, aim: 0, fire: false, reload: false, interact: false },
    prevInteract: false, invuln: 1200, kills: 0
  };
}
function joinRoom(ws, room, name) {
  if (room.players.size >= 4) return send(ws, { type: "error", message: "房間已滿，最多 4 位玩家。" });
  if (room.started) return send(ws, { type: "error", message: "遊戲已經開始，請加入其他房間。" });
  const p = makePlayer(ws, name, room.players.size);
  room.players.set(p.id, p);
  ws.playerId = p.id;
  ws.roomCode = room.code;
  ws.isAlive = true;
  send(ws, { type: "joined", id: p.id, code: room.code });
  lobbyState(room);
}
function startGame(room) {
  room.started = true;
  room.bullets = [];
  room.pickups = newPickups();
  room.winner = null;
  room.over = false;
  let i = 0;
  for (const p of room.players.values()) {
    const spawns = [[95, 95], [805, 95], [95, 505], [805, 505]];
    p.x = spawns[i][0]; p.y = spawns[i][1]; p.hp = 100; p.alive = true;
    p.weapon = "pistol"; p.ammo = WEAPONS.pistol.ammo;
    p.cooldown = 0; p.reloadTimer = 0; p.invuln = 1500; p.kills = 0;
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
function blocked(x, y, r) {
  if (x < r || y < r || x > MAP_W - r || y > MAP_H - r) return true;
  return OBSTACLES.some(o => circleRect(x, y, r, o));
}
function spawnBullet(room, p, angle, weapon) {
  const def = WEAPONS[weapon];
  const a = angle + (Math.random() - 0.5) * def.spread;
  room.bullets.push({
    id: crypto.randomUUID(), owner: p.id, team: p.team,
    x: p.x + Math.cos(a) * 22, y: p.y + Math.sin(a) * 22,
    vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
    damage: def.damage, life: 1100, color: def.color
  });
}
function maybeEnd(room) {
  const alive = [...room.players.values()].filter(p => p.alive);
  if (room.mode === "ffa") {
    if (alive.length <= 1) {
      room.over = true;
      room.winner = alive[0] ? { label: alive[0].name + " 獲得第一名！" } : { label: "平手！" };
    }
  } else {
    const teams = new Set(alive.map(p => p.team));
    if (teams.size <= 1) {
      room.over = true;
      room.winner = alive.length ? { label: "隊伍 " + (alive[0].team + 1) + " 獲勝！" } : { label: "平手！" };
    }
  }
}
function tickRoom(room, dt) {
  if (!room.started || room.over) return;
  const now = Date.now();

  for (const p of room.players.values()) {
    if (!p.alive) continue;
    p.cooldown = Math.max(0, p.cooldown - dt);
    p.invuln = Math.max(0, p.invuln - dt);

    if (p.input.reload && p.reloadTimer <= 0 && p.ammo < WEAPONS[p.weapon].ammo) {
      p.reloadTimer = WEAPONS[p.weapon].reload;
    }
    if (p.reloadTimer > 0) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) p.ammo = WEAPONS[p.weapon].ammo;
    }

    const len = Math.hypot(p.input.mx, p.input.my) || 1;
    const mx = p.input.mx / len, my = p.input.my / len;
    const speed = 220;
    const nx = p.x + mx * speed * dt / 1000;
    const ny = p.y + my * speed * dt / 1000;
    if (!blocked(nx, p.y, 18)) p.x = nx;
    if (!blocked(p.x, ny, 18)) p.y = ny;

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
      const def = WEAPONS[p.weapon];
      for (let n = 0; n < def.pellets; n++) spawnBullet(room, p, p.input.aim, p.weapon);
      p.ammo--;
      p.cooldown = def.cooldown;
    }
  }

  for (const k of room.pickups) {
    if (!k.active && now >= k.respawnAt) k.active = true;
  }

  const nextBullets = [];
  for (const b of room.bullets) {
    b.x += b.vx * dt / 1000;
    b.y += b.vy * dt / 1000;
    b.life -= dt;
    if (b.life <= 0 || b.x < 0 || b.y < 0 || b.x > MAP_W || b.y > MAP_H ||
        OBSTACLES.some(o => b.x > o.x && b.x < o.x + o.w && b.y > o.y && b.y < o.y + o.h)) continue;

    let hit = false;
    for (const p of room.players.values()) {
      if (!p.alive || p.id === b.owner || (room.mode === "teams" && p.team === b.team)) continue;
      if (p.invuln > 0) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < 21) {
        p.hp -= b.damage;
        hit = true;
        if (p.hp <= 0) {
          p.hp = 0; p.alive = false;
          const killer = room.players.get(b.owner);
          if (killer) killer.kills++;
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
    type: "state",
    mode: room.mode,
    started: room.started,
    over: room.over,
    winner: room.winner,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, x: p.x, y: p.y, hp: p.hp,
      alive: p.alive, team: p.team, color: p.color,
      weapon: p.weapon, ammo: p.ammo, reload: p.reloadTimer > 0, kills: p.kills,
      invuln: p.invuln > 0
    })),
    bullets: room.bullets.map(b => ({ x: b.x, y: b.y, color: b.color })),
    pickups: room.pickups.map(k => ({ x: k.x, y: k.y, weapon: k.weapon, active: k.active })),
    obstacles: OBSTACLES
  };
}
function broadcast(room) {
  const state = JSON.stringify(publicState(room));
  for (const p of room.players.values()) {
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(state);
  }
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
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "create") {
      const code = code6();
      const room = { code, hostId: null, mode: msg.mode === "teams" ? "teams" : "ffa", players: new Map(), started: false, over: false, bullets: [], pickups: [] };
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

    if (msg.type === "start") {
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
      player.input.fire = !!i.fire;
      player.input.reload = !!i.reload;
      player.input.interact = !!i.interact;
    }
    if (msg.type === "rematch" && player.id === room.hostId) {
      if (room.players.size >= 2) startGame(room);
    }
  });

  ws.on("close", () => {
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
  const now = Date.now();
  const dt = Math.min(50, now - last);
  last = now;
  for (const room of rooms.values()) {
    tickRoom(room, dt);
    if (room.started) broadcast(room);
  }
}, 1000 / 30);

server.listen(PORT, () => console.log(`我要第一名 幹 is running on port ${PORT}`));
