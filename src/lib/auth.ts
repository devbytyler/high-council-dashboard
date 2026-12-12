import { betterAuth } from "better-auth";
import { magicLink } from "better-auth/plugins";
import { isValidEmail, loadAccess } from "../worker/access.ts";

const DAY = 24 * 60 * 60;
const RESEND_URL = "https://api.resend.com/emails";

export function normalizeEmail(email: string) {
	return email.trim().toLowerCase();
}

export function createAuth(options: {
	db: D1Database;
	secret: string;
	origin: string;
	resendKey?: string;
	resendFrom?: string;
}) {
	return betterAuth({
		database: options.db,
		secret: options.secret,
		baseURL: options.origin,
		logger: { disabled: true },
		telemetry: { enabled: false },
		advanced: {
			cookiePrefix: "dashboard",
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},
		session: {
			expiresIn: 90 * DAY,
			updateAge: 0,
		},
		databaseHooks: {
			session: {
				create: {
					before: async (session, context) => {
						const user = await context?.context.internalAdapter.findUserById(session.userId);
						if (!user?.emailVerified || !isValidEmail(user.email.trim())) return false;
						const access = await loadAccess(options.db, normalizeEmail(user.email));
						return access.readable.size > 0;
					},
				},
			},
		},
		plugins: [
			magicLink({
				storeToken: "hashed",
				async sendMagicLink({ email, url }) {
					const link = new URL(url);
					link.searchParams.delete("errorCallbackURL");
					const response = await fetch(RESEND_URL, {
						method: "POST",
						headers: {
							Authorization: `Bearer ${options.resendKey}`,
							"Content-Type": "application/json",
						},
						signal: AbortSignal.timeout(10_000),
						body: JSON.stringify({
							from: options.resendFrom,
							to: email,
							subject: "Sign in to the Temple and Family History dashboard",
							text: `Open this one-time link to sign in:\n\n${link}\n\nThe link expires in five minutes. If you did not request it, ignore this email.`,
						}),
					});
					if (!response.ok) {
						console.error("Resend rejected dashboard sign-in email", response.status);
						throw new Error("Unable to send sign-in email.");
					}
				},
			}),
		],
	});
}
