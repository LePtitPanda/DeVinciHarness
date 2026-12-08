"use client";

/**
 * The update popup (DeVinci, 2026-12: was a corner banner). The shell pushes
 * "lh:update-status" once a staged update exists (electron/main.cjs
 * update-downloaded), with the release notes as plain lines. Browser builds
 * have no window.lh and never see a push: renders null.
 *
 * "Later" hides this version for the mounted window only; the update still
 * installs on quit (autoInstallOnAppQuit) or via Settings.
 */

import { useState } from "react";
import { useUpdateState } from "@/components/settings/update-settings.tsx";

export default function UpdateBanner() {
	const { state: ready } = useUpdateState();
	const [dismissedVersion, setDismissedVersion] = useState<string | null>();
	if (ready?.status !== "downloaded" || ready.version === dismissedVersion) return null;
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" data-testid="update-banner">
			<div role="dialog" aria-modal="true" aria-labelledby="update-title" className="w-full max-w-sm rounded-xl border border-border bg-popover p-5 shadow-xl">
				<h2 id="update-title" className="text-base font-medium">DeVinciHarness {ready.version ?? ""} is ready</h2>
				{ready.notes && (
					<div className="mt-3 max-h-60 overflow-y-auto whitespace-pre-line text-sm text-muted-foreground">{ready.notes}</div>
				)}
				<div className="mt-5 flex flex-row-reverse justify-start gap-2">
					<button
						type="button"
						autoFocus
						onClick={() => window.lh?.installUpdate?.()}
						className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
					>
						Restart to update
					</button>
					<button
						type="button"
						aria-label="Dismiss update notification"
						onClick={() => setDismissedVersion(ready.version)}
						className="rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Later
					</button>
				</div>
			</div>
		</div>
	);
}
