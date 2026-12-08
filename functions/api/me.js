// Backwards-compatible route for clients that used /api/me before cookie sessions.
export { onRequestGet } from "./auth/me.js";
