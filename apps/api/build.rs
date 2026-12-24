//! Rebuilds when a migration is added, because `sqlx::migrate!` can't see new files by itself.

fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
