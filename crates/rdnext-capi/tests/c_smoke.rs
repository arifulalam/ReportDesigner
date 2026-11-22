//! Compiles tests/smoke.c with the system C compiler against the freshly built shared library and runs it.
use std::path::PathBuf;
use std::process::Command;

#[test]
fn c_program_can_use_the_library() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let target = dir.join("../../target").join(if cfg!(debug_assertions) { "debug" } else { "release" });
    let lib = ["librdnext.so", "librdnext.dylib"].iter().map(|f| target.join(f)).find(|p| p.exists());
    let Some(_lib) = lib else { eprintln!("shared library not built (run `cargo build -p rdnext-capi`); skipping"); return };
    let exe = std::env::temp_dir().join("rd-c-smoke");
    let cc = std::env::var("CC").unwrap_or_else(|_| "cc".into());
    let build = Command::new(&cc).args(["-D_GNU_SOURCE", "-Wall", "-Wextra", "-Werror", "-o"]).arg(&exe).arg(dir.join("tests/smoke.c"))
        .arg(format!("-I{}", dir.join("include").display())).arg(format!("-L{}", target.display())).args(["-lrdnext", &format!("-Wl,-rpath,{}", target.display())]).output();
    let Ok(build) = build else { eprintln!("no C compiler; skipping"); return };
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    let run = Command::new(&exe).output().unwrap();
    assert!(run.status.success(), "stdout: {} stderr: {}", String::from_utf8_lossy(&run.stdout), String::from_utf8_lossy(&run.stderr));
}
