fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        use std::process::Command;
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let arch = if std::env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" {
            "arm64"
        } else {
            "x86_64"
        };
        println!("cargo:rerun-if-changed=src/capture.m");
        let obj = out.join("capture.o");
        assert!(Command::new("xcrun")
            .args([
                "clang",
                "-arch",
                arch,
                "-mmacosx-version-min=14.0",
                "-fobjc-arc",
                "-fblocks",
                "-c",
                "src/capture.m",
                "-o"
            ])
            .arg(&obj)
            .status()
            .unwrap()
            .success());
        assert!(Command::new("xcrun")
            .args(["ar", "rcs"])
            .arg(out.join("libaznative.a"))
            .arg(obj)
            .status()
            .unwrap()
            .success());
        println!("cargo:rustc-link-search=native={}", out.display());
        println!("cargo:rustc-link-lib=static=aznative");
        for f in [
            "ScreenCaptureKit",
            "AppKit",
            "CoreGraphics",
            "Foundation",
            "Vision",
            "CoreMedia",
            "CoreVideo",
            "ApplicationServices",
        ] {
            println!("cargo:rustc-link-lib=framework={f}");
        }
    }
    tauri_build::build()
}
