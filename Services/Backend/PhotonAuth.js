const jwt = require("jsonwebtoken");

async function verifyPhotonIdentity(authorization, secret, users) {
  if (typeof authorization !== "string" || authorization.length > 4096 || !secret) return null;
  const token = authorization.replace(/^Bearer +/i, "");
  let claims;
  try {
    claims = jwt.verify(token, secret, { algorithms: ["HS256"], issuer: "StumbleVegaPhoton" });
  } catch {
    return null;
  }
  if (!claims || typeof claims.exp !== "number" ||
      typeof claims.deviceId !== "string" || !claims.deviceId ||
      typeof claims.stumbleId !== "string" || !claims.stumbleId) return null;
  const account = await users.findOne({ deviceId: claims.deviceId });
  if (!account || account.stumbleId !== claims.stumbleId || account.isBanned ||
      !Number.isSafeInteger(account.id) || account.id <= 0) return null;
  const duplicates = await users.countDocuments({
    $or: [{ id: account.id }, { deviceId: claims.deviceId }, { stumbleId: claims.stumbleId }],
  }, { limit: 2 });
  return duplicates === 1 ? String(account.id) : null;
}

module.exports = { verifyPhotonIdentity };
