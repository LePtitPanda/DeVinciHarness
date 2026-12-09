/**
 * THE WEAK-MODEL ARGUMENT HEAL — the pure core (owner, 2026-10-09 —
 * generalize the 2026-10-04 practice heal; see agent/tools/heal.ts for
 * the registry-wide wiring story). Lives in core because BOTH seams need
 * it (the tool-parts law: display parses mirror boundary coercion or a
 * healed-at-boundary call whose record keeps the RAW arguments renders
 * as an invisible pending quiz):
 *
 *   - the agent boundary: pi's prepareArguments seam, BEFORE TypeBox
 *     validation (withArgumentHeal / healToolRecord);
 *   - the display parse: tool-parts' parseQuizInput, before
 *     boundaryParse — the persisted record keeps raw arguments, so the
 *     same wobble heals on read.
 *
 * Born of the GLM incident (owner, 2026-10-04): 19 consecutive rejected
 * `problem` calls, every one carrying `"mode": "\"recall\""` — a
 * JSON-string-encoded enum — while TypeBox's error text `must be equal
 * to constant` never named the expected values, so the model re-emitted
 * the identical payload each time; the 2026-10-09 whitehead session ran
 * the same loop on quiz `type` for ten turns. A STRING value where the
 * schema expects a literal union / boolean / null / number / array is
 * JSON.parse-d and kept when the parsed value satisfies the expectation.
 * Well-formed args pass through UNTOUCHED (same reference); unhealable
 * values stay for validation to reject honestly.
 */

/** One property schema: TypeBox (literal unions carry anyOf[{const}]) or a plugin's plain
 *  JSON Schema (enum, type arrays, nested properties/items). */
type PropSchema = {
	type?: string | string[];
	const?: unknown;
	enum?: unknown[];
	anyOf?: PropSchema[];
	oneOf?: PropSchema[];
	properties?: Record<string, PropSchema>;
	items?: PropSchema;
	required?: string[];
	additionalProperties?: unknown;
};

const members = (prop: PropSchema): PropSchema[] => [...(prop.anyOf ?? []), ...(prop.oneOf ?? [])];

/** The literal values a property accepts ([] when it is not a literal
 *  union / bare literal). */
function literalsOf(prop: PropSchema): unknown[] {
	if (members(prop).length) return members(prop).flatMap((m) => literalsOf(m));
	if (prop.enum) return prop.enum;
	return "const" in prop ? [prop.const] : [];
}

/** Every JSON type the property accepts ([] = unconstrained). */
function typesOf(prop: PropSchema): string[] {
	const own = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
	return [...own, ...members(prop).flatMap(typesOf)];
}

/** Does the property accept null (Type.Null standalone or as a union
 *  member)? */
function acceptsNull(prop: PropSchema): boolean {
	return typesOf(prop).includes("null") || literalsOf(prop).includes(null);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function fits(value: unknown, types: string[]): boolean {
	return types.some((t) => t === "object" ? isPlainObject(value) : t === "array" ? Array.isArray(value)
		: t === "integer" ? Number.isInteger(value) : t === "null" ? value === null : typeof value === t);
}
/** The object/array schema a union member describes, for recursing. */
function shapeOf(prop: PropSchema, kind: "object" | "array"): PropSchema | undefined {
	if (typesOf({ type: prop.type }).includes(kind) || (kind === "object" ? prop.properties : prop.items)) return prop;
	for (const m of members(prop)) { const s = shapeOf(m, kind); if (s) return s; }
	return undefined;
}

/** JSON.parse that never throws (undefined for malformed input). */
function tryParse(raw: string): unknown {
	try {
		return JSON.parse(raw) as unknown;
	} catch (error) {
		// Fork: weak models append stray fields after the closing brace (`{…}, "language": "sql"}`); keep the complete value.
		const end = /after JSON at position (\d+)/.exec((error as Error).message)?.[1];
		if (end) { try { return JSON.parse(raw.slice(0, Number(end))) as unknown; } catch { /* fall through */ } }
		try {
			return JSON.parse(escapeLatexBackslashes(raw)) as unknown;
		} catch {
			return repairInnerQuotes(raw);
		}
	}
}

/** Fork: a JSON-encoded object holding code often leaves a quote of the code unescaped
 *  (`Console.WriteLine($"Prix…")`) or keeps raw newlines/tabs. Where the parser stops right
 *  after a string that ended too early, that closing quote was the code's own: escape it and
 *  parse again; raw control characters become escapes. undefined when it still fails. */
function repairInnerQuotes(raw: string): unknown {
	let s = raw;
	for (let attempt = 0; attempt < 200; attempt++) {
		try { return JSON.parse(s) as unknown; } catch (error) {
			const message = (error as Error).message;
			const at = Number(/position (\d+)/.exec(message)?.[1] ?? -1);
			if (at < 0) return undefined;
			if (/after JSON at position/.test(message)) { s = s.slice(0, at); continue; }
			if (/control character/i.test(message)) {
				s = s.slice(0, at) + ({ "\n": "\\n", "\r": "\\r", "\t": "\\t" }[s[at]!] ?? " ") + s.slice(at + 1);
				continue;
			}
			if (!/Expected ',' or '?[}\]]'? after|Expected ':' after/.test(message)) return undefined;
			const quote = s.lastIndexOf("\"", at - 1);
			if (quote <= 0) return undefined;
			s = `${s.slice(0, quote)}\\${s.slice(quote)}`;
		}
	}
	return undefined;
}

/** Fork: models often JSON-encode an array whose strings hold LaTeX (`$\infty$`,
 *  `\frac`) with single backslashes, which JSON rejects (`\i`) or silently mangles
 *  (`\f` = form feed). Used only after a plain parse failed: a backslash that cannot
 *  start a JSON escape, or starts a LaTeX command (`\frac`, `\nabla`, `\times`…),
 *  becomes a literal backslash. `\n` before a capital/space stays a newline. */
export function escapeLatexBackslashes(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const c = raw[i];
		if (c !== "\\") { out += c; continue; }
		const next = raw[i + 1] ?? "";
		if (next === "\\" || next === "\"" || next === "/") { out += c + next; i++; continue; }
		const escape = /[bfnrt]/.test(next) && !/[a-z]/.test(raw[i + 2] ?? "");
		const unicode = next === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6));
		out += escape || unicode ? c : "\\\\";
	}
	return out;
}

/** Heal one value against its schema; the same reference when nothing changed.
 *  Fork (weak NVIDIA/open models): beyond JSON-encoded scalars this also parses JSON-encoded
 *  objects, recurses into nested objects/arrays, matches literals case-insensitively, wraps a
 *  lone item where an array is expected, drops null for optional fields and, where the schema
 *  forbids extra keys, drops the stray ones (e.g. `language` copied from another tool). */
function healValue(value: unknown, prop: PropSchema, depth: number): unknown {
	if (depth > 8) return value;
	const literals = literalsOf(prop), types = typesOf(prop);
	if (typeof value === "string") {
		if (literals.length > 0) {
			if (literals.includes(value)) return value;
			const parsed = tryParse(value);
			if (literals.includes(parsed)) return parsed;
			const loose = (v: unknown) => String(v).trim().replace(/^["':]+|["':]+$/g, "").toLowerCase();
			const match = literals.find((l) => typeof l === "string" && loose(l) === loose(value));
			if (match !== undefined) return match;
			// The literal members are typed "string" too, so never fall through to "a string is fine".
			return parsed === null && acceptsNull(prop) ? null : value;
		}
		if (types.length === 0 || types.includes("string")) return value;
		const parsed = tryParse(value);
		if (parsed !== undefined && fits(parsed, types)) return healValue(parsed, prop, depth + 1);
		// A lone string where an array of strings is expected.
		const list = shapeOf(prop, "array");
		if (list?.items && typesOf(list.items).includes("string")) return [value];
		return value;
	}
	if (Array.isArray(value)) {
		const list = shapeOf(prop, "array");
		if (!list?.items) return value;
		let out: unknown[] | null = null;
		value.forEach((item, i) => {
			const next = healValue(item, list.items!, depth + 1);
			if (next !== item) { out ??= [...value]; out[i] = next; }
		});
		return out ?? value;
	}
	if (isPlainObject(value)) {
		const shape = shapeOf(prop, "object");
		if (!shape?.properties) {
			// A lone object where an array of objects is expected.
			const list = shapeOf(prop, "array");
			return list?.items && shapeOf(list.items, "object") && !types.includes("object") ? [healValue(value, list.items, depth + 1)] : value;
		}
		let out: Record<string, unknown> | null = null;
		const required = new Set(shape.required ?? []);
		for (const [key, raw] of Object.entries(value)) {
			const sub = shape.properties[key];
			if (!sub) {
				if (shape.additionalProperties === false) { out ??= { ...value }; delete out[key]; }
				continue;
			}
			if (raw === null && !required.has(key) && !acceptsNull(sub)) { out ??= { ...value }; delete out[key]; continue; }
			const next = healValue(raw, sub, depth + 1);
			if (next !== raw) { out ??= { ...value }; out[key] = next; }
		}
		return out ?? value;
	}
	return value;
}

export function healEncodedArguments(
	args: unknown,
	schema: { properties?: Record<string, PropSchema> },
): unknown {
	if (!isPlainObject(args) || !schema.properties) return args;
	return healValue(args, { type: "object", ...schema } as PropSchema, 0);
}
