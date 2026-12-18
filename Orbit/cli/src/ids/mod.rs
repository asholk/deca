// Identifiers: prefix + ULID (lj_, chs_, ent_), machineId (16 hex), daemon token (64 hex).
use rand::RngCore;

/// new_id("lj") -> "lj_01J...". 26-char Crockford base32 ULID.
pub fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", ulid::Ulid::generate())
}

/// `n` random bytes from the OS-seeded generator as lower-case hex.
pub fn random_hex(n: usize) -> String {
    let mut buf = vec![0u8; n];
    rand::rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

/// 16 hex chars.
pub fn new_machine_id() -> String {
    random_hex(8)
}

/// 64 hex chars.
pub fn new_daemon_token() -> String {
    random_hex(32)
}
