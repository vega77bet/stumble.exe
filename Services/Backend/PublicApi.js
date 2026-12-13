const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");

const sessionDurationMs = 86400000;
const devicePattern = /^(wave-client-(main|a|b)|test-[a-f0-9]{32})$/;
const tokenPattern = /^[a-f0-9]{64}$/;

function limit(maxRequests) {
  let count = 0;
  let expires = 0;
  return (_req, res, next) => {
    const now = Date.now();
    if (now >= expires) {
      expires = now + 60000;
      count = 0;
    }
    if (++count <= maxRequests) return next();
    res.set("Retry-After", String(Math.ceil((expires - now) / 1000)));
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

function mount(app, express, { database, UserModel, MatchmakingController, sendShared, generatePhotonJwt }) {
  const router = express.Router({ caseSensitive: true });
  const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
  const noCache = (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
  router.get("/", (_req, res) => res.type("text").send("Stumble EXE — API do jogo"));
  router.get("/api/v1/ping", (_req, res) => res.json({ status: "ok" }));
  router.get("/onlinecheck", (_req, res) => res.send("OK"));
  router.get("/user/config", sendShared);

  router.post("/api/v1/userLoginExternal", noCache, limit(90), express.json({ limit: "4kb" }), asyncRoute(async (req, res) => {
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
    if (!user || !tokenPattern.test(user.publicCredentialHash || "") ||
        !timingSafeEqual(Buffer.from(digest), Buffer.from(user.publicCredentialHash))) {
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
    return res.json({ userId: user.id, username: user.username, accessToken: user.token, PhotonJwt: await generatePhotonJwt(user), User: profile(user), serverAssignedIdentity: true });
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
  const authenticatedLimit = limit(300);
  router.get("/api/v1/profile", noCache, authenticatedLimit, requireSession, (req, res) => res.json(profile(req.user)));
  router.get("/matchmaking/filter", noCache, authenticatedLimit, requireSession, (req, res) => {
    req.query = { deviceId: req.user.deviceId };
    return MatchmakingController.getMatchmakingFilter(req, res);
  });
  router.use((err, _req, res, _next) => {
    const status = err.status === 400 || err.status === 413 ? err.status : 500;
    res.status(status).json({ message: status === 500 ? "Falha interna." : "Requisição inválida." });
  });

  app.use(router);
  app.use((req, res, next) => {
    if ((req.method === "GET" || req.method === "HEAD") && req.path === "/health") return next();
    return res.sendStatus(404);
  });
}

module.exports = { mount };
