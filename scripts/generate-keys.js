// Makes the key pair that signs this app in to Epic.
//   keys.json  private, stays on your machine
//   jwks.json  public, goes at the JWK Set URL registered with Epic
import fs from 'fs'
import jose from 'node-jose'

if (fs.existsSync('keys.json')) {
  console.error('keys.json already exists. Move it away first if you really want a new key.')
  process.exit(1)
}

const keyStore = jose.JWK.createKeyStore()
await keyStore.generate('RSA', 2048, { alg: 'RS384', use: 'sig' })
fs.writeFileSync('keys.json', JSON.stringify(keyStore.toJSON(true), null, 2), { mode: 0o600, flag: 'wx' })
fs.writeFileSync('jwks.json', JSON.stringify(keyStore.toJSON(), null, 2))
console.log('Wrote keys.json (private, do not share) and jwks.json (public).')
