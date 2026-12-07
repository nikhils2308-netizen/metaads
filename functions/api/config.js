// Public setting the page needs for Google sign-in. The Client ID is public by design; never put the client secret here.
import { json } from "../../lib/verify.js";
export function onRequestGet({ env }) {
  return json(200, { googleClientId: env.GOOGLE_CLIENT_ID || "" });
}
