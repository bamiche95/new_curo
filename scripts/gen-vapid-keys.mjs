/**
 * Prints a fresh VAPID key pair for Web Push.
 *
 *   npm run mail:gen-vapid
 *
 * Two P-256 keys, URL-safe base64: the private one signs each push request, and the public one is
 * handed to the browser when it subscribes, so the push service can check that the request really
 * came from this server.
 *
 * WHAT CHANGING THEM COSTS
 *
 * Every existing subscription is bound to the public key it was created with. Replacing the pair
 * invalidates all of them at once — every browser has to turn desktop alerts off and on again — so
 * generate it once per deployment and keep it beside `EMAIL_SECRET_KEY`. Two deployments (the
 * server and a laptop pointing at the same database) must share the same pair, or the laptop cannot
 * deliver to the subscriptions the server collected.
 *
 * The subject is who to contact if a push service has a question about the traffic: a `mailto:` or
 * an `https:` URL. Apple refuses a push without one.
 */
import { generateVAPIDKeys } from 'web-push';

const { publicKey, privateKey } = generateVAPIDKeys();

console.log('\nAdd these three lines to .env (and to the server\'s environment):\n');
console.log(`MAIL_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`MAIL_VAPID_PRIVATE_KEY=${privateKey}`);
console.log('MAIL_PUSH_SUBJECT=mailto:admin@recman.com\n');
console.log('Optional: MAIL_PUSH_ENABLED=0 turns sending off while keeping the keys, and');
console.log('MAIL_NOTIFY_WINDOW_MINUTES (default 15) is how far back a run may look for new mail.');
console.log('\nKeep the keys: replacing them makes every browser subscribe again.');
