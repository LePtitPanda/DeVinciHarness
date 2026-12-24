/** Where the Android app's update stands; GET /api/android. */
export type AndroidUpdateState =
	| { status: "idle" | "checking" | "up-to-date" | "installing" }
	| { status: "available"; version: string }
	| { status: "downloading"; version: string; percent: number }
	| { status: "error"; error: string };
