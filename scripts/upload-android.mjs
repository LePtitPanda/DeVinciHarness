/**
 * upload-android.mjs <apk> — used by .github/workflows/android.yml.
 * Puts the APK on the draft release of the version in package.json, making the
 * draft if there is none. A draft made here is a pre-release: should it be
 * published without the computer installers, computers do not mistake it for
 * their own update. The tablet looks at pre-releases too.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"));
const repository = process.env.GITHUB_REPOSITORY, tag = `v${version}`;
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

// Drafts have no tag yet, so they are only found by listing.
const matches = JSON.parse(gh("api", `repos/${repository}/releases?per_page=100`)).filter(release => [tag, version].includes(release.tag_name));
if (matches.length > 1) fail(`Several releases are named ${tag}. Remove the extra ones first.`);
if (matches[0] && !matches[0].draft) fail(`${tag} is already published. Raise the version in package.json, then run this again.`);
const release = matches[0] ?? JSON.parse(gh("api", "-X", "POST", `repos/${repository}/releases`,
	"-f", `tag_name=${tag}`, "-f", `target_commitish=${process.env.GITHUB_SHA}`, "-f", `name=${version}`, "-F", "draft=true", "-F", "prerelease=true",
	"-f", "body="));

const file = path.join(path.dirname(process.argv[2]), `DeVinciHarness-${version}-android.apk`);
fs.copyFileSync(process.argv[2], file);
gh("release", "upload", release.tag_name, file, "--repo", repository, "--clobber");
console.log(`${path.basename(file)} is on the draft release ${tag}: ${release.html_url}`);

function fail(message) {
	console.error(`::error::${message}`);
	process.exit(1);
}
