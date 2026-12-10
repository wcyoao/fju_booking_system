const crypto = require('crypto');

const TOKEN_SECRET =
  process.env.AUTH_SECRET || process.env.JWT_SECRET || 'fju-thsr-booking-secret-2026';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天有效

function base64UrlEncode(str) {
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signToken(user) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      uid: user.Users_ID,
      account: user.Account,
      name: user.Name,
      exp: Date.now() + TOKEN_TTL_MS,
    })
  );
  const sig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  if (sig !== expectedSig) return null;

  try {
    const data = JSON.parse(base64UrlDecode(payload));
    if (!data.uid || (data.exp && Date.now() > data.exp)) return null;
    return {
      Users_ID: Number(data.uid),
      Account: data.account,
      Name: data.name,
    };
  } catch {
    return null;
  }
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const user = verifyToken(token);

  if (!user) {
    return res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      message: '請先登入會員後再進行此操作',
    });
  }

  req.user = user;
  next();
}

module.exports = {
  signToken,
  verifyToken,
  requireAuth,
};
