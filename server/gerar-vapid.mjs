// Gera um par de chaves VAPID. Guarde a privada em segredo.
import { createECDH } from 'node:crypto';
const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
console.log('VAPID_PUBLIC_KEY=' + ecdh.getPublicKey().toString('base64url'));
console.log('VAPID_PRIVATE_KEY=' + ecdh.getPrivateKey().toString('base64url').padStart(43, 'A'));
