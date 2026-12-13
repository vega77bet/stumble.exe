const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");

const sessionDurationMs = 86400000;
const devicePattern = /^(wave-client-(main|a|b)|test-[a-f0-9]{32})$/;
const tokenPattern = /^[a-f0-9]{64}$/;

function limit(maxRequests, keyFor = req => req.ip || req.socket.remoteAddress) {
  const windows = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = keyFor(req);
    let entry = windows.get(key);
    if (!entry || now >= entry.expires) {
      for (const [id, value] of windows) if (now >= value.expires) windows.delete(id);
      if (windows.size >= 10000 && !windows.has(key)) return res.sendStatus(429);
      entry = { count: 0, expires: now + 60000 };
      windows.set(key, entry);
    }
    if (++entry.count <= maxRequests) return next();
    res.set("Retry-After", String(Math.ceil((entry.expires - now) / 1000)));
    return res.status(429).json({ message: "Tente novamente em instantes." });
  };
}

function profile(user) {
  return {
    id: user.id,
    username: user.username,
    country: user.country,
    experience: user.experience,
    crowns: user.crowns,
    equippedCosmetics: user.equippedCosmetics
  };
}

function mount(app, express, { database, UserModel, MatchmakingController, TournamentXController: injectedTournamentXController, sendShared, generatePhotonJwt }) {
  const TournamentXController = injectedTournamentXController || require("./BackendUtils").TournamentXController;
  const router = express.Router({ caseSensitive: true });
  const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
  const noCache = (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
  const jsonBody = express.json({ limit: "16kb" });
  router.get("/", (_req, res) => res.type("text").send("Stumble EXE — API do jogo"));
  router.get("/api/v1/ping", (_req, res) => res.json({ status: "ok" }));
  router.get("/onlinecheck", (_req, res) => res.send("OK"));
  router.get("/user/config", sendShared);
  const updates = require('node:path').join(__dirname, 'VegaUpdates');
  router.get('/vega-update/manifest.json', noCache, (_req, res) => res.sendFile(require('node:path').join(updates, 'manifest.json')));
  router.get('/vega-update/files/:hash', (req, res, next) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.hash)) return res.sendStatus(404);
    res.sendFile(require('node:path').join(updates, req.params.hash + '.dll'), error => { if (error) next(error); });
  });

  router.post("/api/v1/userLoginExternal", noCache, limit(600), express.json({ limit: "4kb" }), asyncRoute(async (req, res) => {
    const { deviceId, clientToken, createNewUser } = req.body || {};
    if (typeof deviceId !== "string" || !devicePattern.test(deviceId) ||
        typeof clientToken !== "string" || !tokenPattern.test(clientToken)) {
      return res.status(400).json({ message: "Credencial de instalação inválida." });
    }
    if (!database.ready) return res.sendStatus(503);
    const digest = createHash("sha256").update(clientToken).digest("hex");
    const accountDeviceId = deviceId.startsWith("wave-client-")
      ? "public-" + createHash("sha256").update(deviceId + ":" + clientToken).digest("hex")
      : deviceId;
    let user = await UserModel.findByDeviceId(accountDeviceId);
    if (!user && createNewUser === 1) {
      try {
        user = await UserModel.create(accountDeviceId, { Version: "0.71" }, digest);
      } catch (error) {
        if (error.code !== 11000) throw error;
        user = await UserModel.findByDeviceId(accountDeviceId);
        if (!user) throw error;
      }
    }
    const credentialMismatch = user && (!tokenPattern.test(user.publicCredentialHash || "") ||
      !timingSafeEqual(Buffer.from(digest), Buffer.from(user.publicCredentialHash)));
    if (!user || credentialMismatch && user.publicCredentialHash !== digest) {
      return res.status(401).json({ message: "Login recusado." });
    }
    if (user.isBanned) return res.sendStatus(403);
    const now = new Date();
    if (user.tokenExpiresAt <= now) {
      const users = database.collections.Users;
      const activeAccount = { _id: user._id, isBanned: { $ne: true } };
      user = await users.findOneAndUpdate(
        { ...activeAccount, tokenExpiresAt: { $lte: now } },
        { $set: { token: randomBytes(32).toString("hex"), tokenExpiresAt: new Date(+now + sessionDurationMs) } },
        { returnDocument: "after" }
      ) || await users.findOne(activeAccount);
      if (!user) return res.sendStatus(403);
    }
    return res.json({ userId: user.id, username: user.username, accessToken: user.token,
      PhotonJwt: await generatePhotonJwt(user), User: profile(user), serverAssignedIdentity: true });
  }));

  const requireSession = asyncRoute(async (req, res, next) => {
    const header = req.get("authorization") || "";
    const token = header.slice(7);
    if (!header.startsWith("Bearer ") || !tokenPattern.test(token)) return res.sendStatus(401);
    if (!database.ready) return res.sendStatus(503);
    req.user = await database.collections.Users.findOne({
      token, tokenExpiresAt: { $gt: new Date() }, isBanned: { $ne: true },
      publicCredentialHash: { $exists: true }
    });
    if (!req.user) return res.sendStatus(401);
    next();
  });
  router.get("/api/v1/profile", noCache, requireSession, limit(120, req => String(req.user.id)), (req, res) => res.json(profile(req.user)));
  router.get("/matchmaking/filter", noCache, requireSession, limit(120, req => String(req.user.id)), (req, res) => {
    req.query = { deviceId: req.user.deviceId };
    return MatchmakingController.getMatchmakingFilter(req, res);
  });
  const tournamentList = () => (TournamentXController?.tournaments || []).map(t => ({
    id: String(t.id), name: t.nameKey, type: t.type, status: 1,
    maxinvites: t.maxPlayers, currentinvites: t.players?.length || 0,
    partysize: 1, phasecount: t.rounds?.length || 1, roundcount: t.maxRounds || 1,
    tournamenttime: new Date(t.startTime).toISOString(),
    invitationopens: new Date(t.startTime).toISOString(), invitationcloses: new Date(t.endTime).toISOString(),
    checkIn: false, inviteStatus: 0
  }));
  router.post("/api/v2/tournamentGetList", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (req, res) => {
    const tournaments = tournamentList();
    res.json({ tournaments, totalResultCount: tournaments.length, maxResults: tournaments.length, currentPage: 1 });
  });
  router.post("/api/v1/tournamentSignup", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), asyncRoute(async (req, res) => {
    const tournamentId = String(req.body?.tournamentId ?? "");
    const controller = TournamentXController;
    const tournament = controller?.tournaments?.find(t => String(t.id) === tournamentId);
    if (!tournament) return res.status(404).json({ status: 0, message: "Torneio não encontrado" });
    const result = await new Promise(resolve => {
      const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { resolve({ code: this.statusCode, body }); } };
      controller.join({ ...req, params: { tournamentId } }, response).catch(error => resolve({ code: 500, body: { message: error.message } }));
    });
    res.status(result.code).json({ status: result.code === 200 ? 1 : 0, ...(result.body || {}) });
  }));
  router.post("/api/v2/tournamentGetData", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (req, res) => {
    const tournamentId = String(req.body?.tournamentId ?? "");
    const t = TournamentXController?.tournaments?.find(item => String(item.id) === tournamentId);
    if (!t) return res.status(404).json({ status: 0, message: "Torneio não encontrado" });
    const player = t.players?.find(p => p.userId === req.user.id || p.stumbleId === req.user.stumbleId);
    res.json({ status: 1, data: { tournamentData: tournamentList().filter(item => item.id === tournamentId), party: [], userMatch: player ? { id: `match-${tournamentId}`, status: 1, phaseid: 1, groupid: 0, roundid: 1, users: [{ userId: String(req.user.id), nick: req.user.username, checkedIn: req.body?.readyForNextMatch === 1 }] } : null, userMatches: [], userPosition: [] } });
  });
  router.post("/api/v1/tournamentGetMatches", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (req, res) => {
    const tournamentId = String(req.body?.tournamentId ?? "");
    const t = TournamentXController?.tournaments?.find(item => String(item.id) === tournamentId);
    if (!t) return res.status(404).json({ status: 0, matches: [] });
    const player = t.players?.find(p => p.userId === req.user.id || p.stumbleId === req.user.stumbleId);
    const matches = player ? [{ id: `match-${tournamentId}`, status: 1, phaseid: 1, groupid: 0, roundid: 1, users: [{ userId: String(req.user.id), nick: req.user.username, checkedIn: true }] }] : [];
    res.json({ status: 1, matches, pagination: { totalResultCount: matches.length, maxResults: matches.length, currentPage: 1 } });
  });
  router.post("/api/v1/tournamentGetScores", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (_req, res) => {
    res.json({ status: 1, scores: [], pagination: { totalResultCount: 0, maxResults: 50, currentPage: 1 } });
  });
  router.post("/api/v1/gameSessionCreate", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (_req, res) => {
    res.json({ status: 3, code: 1, accepted: true });
  });
  router.post("/api/v1/gameSessionSetResult", jsonBody, noCache, requireSession, limit(120, req => String(req.user.id)), (_req, res) => {
    res.json({ status: 1, code: 1, accepted: true });
  });
  router.use((err, _req, res, _next) => {
    const status = [400,404,413].includes(err.status) ? err.status : 500;
    res.status(status).json({ message: status === 500 ? "Falha interna." : "Requisição inválida." });
  });

  app.use(router);
  app.use((req, res, next) => {
    if ((req.method === "GET" || req.method === "HEAD") && req.path === "/health") return next();
    return res.sendStatus(404);
  });
}

module.exports = { mount };

