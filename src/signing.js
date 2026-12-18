'use strict';
// Bukti request (dpop+jwt ES256); kunci privat hanya hidup untuk satu request.
const crypto = require('node:crypto');
const b64url = buf => Buffer.from(buf).toString('base64url');

function signRequest(url) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } };
  const payload = { jti: crypto.randomBytes(32).toString('base64url'), htm: 'POST', htu: url, iat: Math.floor(Date.now() / 1000) };
  const input = [header, payload].map(o => b64url(JSON.stringify(o))).join('.');
  const sig = crypto.sign('sha256', Buffer.from(input, 'ascii'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return [point.toString('base64'), `${input}.${b64url(sig)}`];
}
module.exports = { signRequest };
