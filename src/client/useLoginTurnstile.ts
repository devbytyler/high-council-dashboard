import { useEffect, useRef, useState } from "react";

type Turnstile = {
	render(
		container: HTMLElement,
		options: {
			sitekey: string;
			action: string;
			appearance: "interaction-only";
			size: "normal" | "compact";
			"response-field": false;
			callback: (token: string) => void;
			"expired-callback": () => void;
			"timeout-callback": () => void;
			"error-callback": () => void;
		},
	): string;
	reset(widgetId: string): void;
	remove(widgetId: string): void;
};

declare global {
	interface Window {
		turnstile?: Turnstile;
	}
}

const loadError = "Unable to load browser verification. Reload this page to try again.";
let loadingScript: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
	if (window.turnstile) return Promise.resolve(window.turnstile);

	loadingScript ??= new Promise<Turnstile>((resolve, reject) => {
		const script = document.createElement("script");
		script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		const fail = () => {
			script.remove();
			reject(new Error(loadError));
		};
		script.onerror = fail;
		script.onload = () => {
			if (window.turnstile) resolve(window.turnstile);
			else fail();
		};
		document.head.append(script);
	}).catch((error) => {
		loadingScript = undefined;
		throw error;
	});

	return loadingScript;
}

export function useLoginTurnstile(active: boolean) {
	const containerRef = useRef<HTMLDivElement>(null);
	const widget = useRef<{ api: Turnstile; id: string } | null>(null);
	const [token, setToken] = useState("");
	const [error, setError] = useState("");

	useEffect(() => {
		const container = containerRef.current;
		if (!active || !container) return;
		let cancelled = false;

		void loadTurnstile()
			.then((api) => {
				if (cancelled) return;
				const id = api.render(container, {
					sitekey: "0x4AAAAAAGi0N5x_MeMntuL8",
					action: "login",
					appearance: "interaction-only",
					size: container.clientWidth < 300 ? "compact" : "normal",
					"response-field": false,
					callback: (value) => {
						if (cancelled) return;
						setError("");
						setToken(value);
					},
					"expired-callback": () => {
						if (!cancelled) setToken("");
					},
					"timeout-callback": () => {
						if (!cancelled) setToken("");
					},
					"error-callback": () => {
						if (cancelled) return;
						setToken("");
						setError("Browser verification failed. If it does not retry, reload this page.");
					},
				});
				widget.current = { api, id };
			})
			.catch(() => {
				if (!cancelled) setError(loadError);
			});

		return () => {
			cancelled = true;
			const current = widget.current;
			widget.current = null;
			current?.api.remove(current.id);
		};
	}, [active]);

	function reset() {
		setToken("");
		const current = widget.current;
		try {
			current?.api.reset(current.id);
		} catch {
			setError("Unable to restart browser verification. Reload this page to try again.");
		}
	}

	return { containerRef, token, error, reset };
}
