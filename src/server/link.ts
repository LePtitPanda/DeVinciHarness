/**
 * What both ends of the PC–tablet link share. TLS from a shared secret (PSK):
 * no certificates. A short code, valid once, only serves to hand over a long
 * random key; see docs/pc-connection-plan.md.
 */
import { constants, scrypt } from "node:crypto";
import { promisify } from "node:util";

export const LINK_PORT = 47620;
/** Who a caller claims to be; the key proves it. */
export const PAIRING = "pair", PAIRED = "tablet";

/** Tickets would let a removed tablet resume its old session without its key. */
export const LINK_TLS = {
	ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
	minVersion: "TLSv1.2",
	maxVersion: "TLSv1.2",
	secureOptions: constants.SSL_OP_NO_TICKET,
} as const;

/** 32 characters that are hard to confuse: ten of them are 50 bits. */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 10;

/** Accepts what a person types: small letters, spaces, dashes. Null when it cannot be a code. */
export function normalizeCode(text: string): string | null {
	const code = text.toUpperCase().replace(/[\s-]/g, "");
	return code.length === CODE_LENGTH && [...code].every(char => CODE_ALPHABET.includes(char)) ? code : null;
}

/** Slow on purpose, so a recorded connection cannot be searched for its code. */
export function pairingKey(code: string): Promise<Buffer> {
	return (promisify(scrypt) as (secret: string, salt: string, length: number, options: object) => Promise<Buffer>)(code, "lh-pair-1", 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}
